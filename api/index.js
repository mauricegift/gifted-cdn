const fs = require('fs');
const path = require('path');
const axios = require('axios');
const express = require('express');
const File = require('./models'); 
const connectDB = require('./db');
const config = require('../config');
const multer = require('multer');
const FormData = require('form-data');
const { rateLimit } = require('express-rate-limit');
const winston = require('winston');
const helmet = require('helmet');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { makeId, sanitizeFilename, parseMimeTypes, timingSafeEqualString } = require('./utils');
const { uploadFile, getFileUrl, deleteFile } = require('./client');

const app = express();

// Logger 
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [new winston.transports.Console({ format: winston.format.simple() })]
});

if (process.env.LOG_TO_FILE === '1') {
  fs.mkdirSync('logs', { recursive: true });
  logger.add(new winston.transports.File({ filename: 'logs/error.log', level: 'error' }));
  logger.add(new winston.transports.File({ filename: 'logs/combined.log' }));
}

const ALLOWED_MIME_TYPES = [
  ...parseMimeTypes(config.imageMimetypes),
  ...parseMimeTypes(config.videoMimetypes),
  ...parseMimeTypes(config.audioMimetypes),
  ...parseMimeTypes(config.docMimetypes)
];

// Add CORS for headers
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, Authorization');
  
  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  
  next();
});

app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '1mb' }));
app.set('trust proxy', 1);
app.set('json spaces', 2);
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../public'), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 uploads/reqs per ip per 1 min
  message: 'Too many upload attempts, please try again later',
  standardHeaders: true,
  legacyHeaders: false
});
const contactLimiter = rateLimit({ windowMs: 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Too many messages, please try again later' } });
const deleteLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many delete attempts, please try again later' } });

const storage = multer.memoryStorage();
const upload = multer({ 
  storage: storage,
  limits: {
    fileSize: 100 * 1024 * 1024,
    files: 1
  }
});

const verifyTurnstile = async (req, res, next) => {
  const turnstileToken = req.headers['turnstile-token'] || req.headers['Turnstile-Token'];
  
  if (!turnstileToken) {
    logger.warn('Turnstile token missing in headers');
    return res.status(400).json({ error: 'CAPTCHA Response is Required' });
  }

  try {
    const response = await axios.post(
      `${config.cfTurnstileApiUrl}/turnstile/v0/siteverify`,
      new URLSearchParams({
        secret: config.cfTurnstileSecret,
        response: turnstileToken,
        remoteip: req.ip
      }),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        timeout: 10000,
      }
    );

    if (!response.data?.success) {
      logger.warn('Turnstile verification failed:', response.data);
      return res.status(400).json({ 
        error: 'Invalid CAPTCHA response',
        details: response.data['error-codes'] || []
      });
    }

    next();
  } catch (error) {
    logger.error('Turnstile verification error:', error);
    res.status(500).json({ 
      error: 'CAPTCHA verification failed',
      details: error.message 
    });
  }
};

const validateFile = (req, res, next) => {
  if (!req.file) {
    logger.warn('No file uploaded');
    return res.status(400).json({ error: 'No file uploaded' });
  }

  if (!ALLOWED_MIME_TYPES.includes(req.file.mimetype)) {
    logger.warn(`File type not allowed: ${req.file.mimetype}`);
    return res.status(400).json({ error: 'File type not allowed' });
  }

  next();
};

// Connect DB
connectDB();


app.get('/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, service: 'gifted-cdn', db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected', uptime: Math.round(process.uptime()) });
});

app.post('/api/sendMessage.php', contactLimiter, upload.single('file'), async (req, res) => {
  const { name, email, phone, message } = req.body;
  const file = req.file;
  if (!name || !message || String(name).length > 100 || String(message).length > 4000 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return res.status(400).json({ ok: false, error: 'Name, a valid email and a message (max 4000 characters) are required.' });
  }
  if (!config.botToken || !config.chatId) return res.status(503).json({ ok: false, error: 'Contact form is not configured.' });

  try {
    const text = `NEW MESSAGE FROM CDN CONTACT FORM:\n\nName: ${name}\nEmail: ${email}\nPhone: ${phone}\nMessage: ${message}`;

    if (file) {
      const formData = new FormData();
      formData.append('chat_id', config.chatId);
      formData.append('caption', text);
      formData.append('document', file.buffer, {
        filename: file.originalname,
        contentType: file.mimetype
      });

      const response = await axios.post(
        `${config.telegramApiUrl}/bot${config.botToken}/sendDocument`,
        formData,
        {
          headers: formData.getHeaders(),
          timeout: 15000
        }
      );

      if (response.data.ok) {
        res.json({ ok: true });
      } else {
        res.status(500).json({ ok: false, error: 'Failed to send message with attachment.' });
      }
    } else {
      const response = await axios.post(`${config.telegramApiUrl}/bot${config.botToken}/sendMessage`, {
        chat_id: config.chatId,
        text: text
      }, { timeout: 10000 });

      if (response.data.ok) {
        res.json({ ok: true });
      } else {
        res.status(500).json({ ok: false, error: 'Failed to send message.' });
      }
    }
  } catch (error) {
    console.error('Error sending message:', error);
    res.status(500).json({ ok: false, error: 'An error occurred while sending the message.' });
  }
});


app.post('/giftedUpload.php', uploadLimiter, upload.single('file'), verifyTurnstile, validateFile, async (req, res) => {
  try {
    if (!req.file) {
      logger.warn('No file selected');
      return res.status(400).json({ error: 'No file selected' });
    }

    let uniqueFilename = `${makeId(8)}-${sanitizeFilename(req.file.originalname)}`;
    logger.info(`Processing upload for file: ${uniqueFilename}`);

    for (let attempt = 0; attempt < 5 && await File.exists({ name: uniqueFilename }); attempt++) {
      uniqueFilename = `${makeId(8)}-${sanitizeFilename(req.file.originalname)}`;
    }

    const fileInfo = await uploadFile(
      uniqueFilename,
      req.file.buffer, 
      req.file.mimetype
    );

    const fileDoc = new File({
      name: uniqueFilename,
      path: fileInfo.path,
      url: fileInfo.url,
      size: fileInfo.size,
      mimetype: fileInfo.mimetype,
      storageClass: fileInfo.storageClass,
      modified: fileInfo.modified,
      deleteKey: req.body.deleteKey ? `sha256:${crypto.createHash('sha256').update(String(req.body.deleteKey)).digest('hex')}` : null
    });

    await fileDoc.save();
    logger.info(`File uploaded successfully: ${uniqueFilename}`);

    res.json({
      ...fileInfo,
      _id: fileDoc._id,
      createdAt: fileDoc.createdAt,
      deleteKey: req.body.deleteKey || null
    });

  } catch (error) {
    logger.error('Upload error:', error);
    res.status(500).json({ error: error.message });
  }
});


// Api Upload Endpoint
app.post('/api/upload.php', uploadLimiter, upload.single('file'), /*verifyTurnstile,*/ validateFile, async (req, res) => {
  try {
    if (!req.file) {
      logger.warn('No file selected');
      return res.status(400).json({ error: 'No file selected' });
    }

    let uniqueFilename = `${makeId(8)}-${sanitizeFilename(req.file.originalname)}`;
    logger.info(`Processing upload for file: ${uniqueFilename}`);

    for (let attempt = 0; attempt < 5 && await File.exists({ name: uniqueFilename }); attempt++) {
      uniqueFilename = `${makeId(8)}-${sanitizeFilename(req.file.originalname)}`;
    }

    const fileInfo = await uploadFile(
      uniqueFilename,
      req.file.buffer, 
      req.file.mimetype
    );

    const fileDoc = new File({
      name: uniqueFilename,
      path: fileInfo.path,
      url: fileInfo.url,
      size: fileInfo.size,
      mimetype: fileInfo.mimetype,
      storageClass: fileInfo.storageClass,
      modified: fileInfo.modified,
      deleteKey: req.body.deleteKey ? `sha256:${crypto.createHash('sha256').update(String(req.body.deleteKey)).digest('hex')}` : null
    });

    await fileDoc.save();
    logger.info(`File uploaded successfully: ${uniqueFilename}`);

    res.json({
      ...fileInfo,
      _id: fileDoc._id,
      createdAt: fileDoc.createdAt,
      deleteKey: req.body.deleteKey || null
    });

  } catch (error) {
    logger.error('Upload error:', error);
    res.status(500).json({ error: error.message });
  }
});


app.route('/api/delete.php')
  .delete(deleteLimiter, async (req, res) => {
    try {
      const { fileName, deleteKey } = req.body;
      
      if (!fileName) {
        logger.warn('Delete request missing filename');
        return res.status(400).json({ error: 'Filename is Required' });
      }

      const fileDoc = await File.findOne({ name: fileName });
      if (!fileDoc) {
        logger.warn(`File not found for deletion: ${fileName}`);
        return res.status(404).json({ error: 'File Not Found' });
      }

      if (!fileDoc.deleteKey) {
        logger.warn(`Attempt to delete file without delete key: ${fileName}`);
        return res.status(403).json({ error: 'File Cannot be Deleted (no delete key was set)' });
      }
      const expectedKey = fileDoc.deleteKey.startsWith('sha256:')
        ? fileDoc.deleteKey.slice(7)
        : fileDoc.deleteKey;
      const providedKey = fileDoc.deleteKey.startsWith('sha256:')
        ? crypto.createHash('sha256').update(String(deleteKey || '')).digest('hex')
        : String(deleteKey || '');
      if (!timingSafeEqualString(expectedKey, providedKey)) {
        logger.warn(`Invalid delete key provided for file: ${fileName}`);
        return res.status(403).json({ error: 'Invalid delete key' });
      }

      const deleteResult = await deleteFile(fileDoc.path);
      await File.deleteOne({ _id: fileDoc._id });
      logger.info(`File deleted successfully: ${fileName}`);

      res.json({
        ...deleteResult,
        _id: fileDoc._id,
        deletedFromDb: true,
        deletedFromServer: true
      });

    } catch (error) {
      logger.error('Delete file error:', error);
      res.status(500).json({ error: error.message });
    }
  });

// Not important as of now
app.route('/file/:filename')
  .get(async (req, res) => {
    try {
      if (!req.params.filename) {
        logger.warn('Get file request missing filename');
        return res.status(400).json({ error: 'Filename required' });
      }

      const fileDoc = await File.findOne({ path: req.params.filename });
      if (!fileDoc) {
        logger.warn(`File not found: ${req.params.filename}`);
        return res.status(404).json({ error: 'File not found' });
      }

      const fileInfo = await getFileUrl(fileDoc.path);
      logger.info(`File retrieved: ${req.params.filename}`);

      res.json({
        ...fileInfo,
        _id: fileDoc._id,
        createdAt: fileDoc.createdAt
      });

    } catch (error) {
      logger.error('Get file error:', error);
      res.status(500).json({ error: error.message });
    }
  });

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File too large' : err.message });
  }
  logger.error('Unhandled error:', err);
  return res.status(500).json({ error: 'Internal Server Error' });
});

app.listen(config.port, () => {
  logger.info(`Server running on port ${config.port}`);
});

