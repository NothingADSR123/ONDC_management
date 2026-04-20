const express = require("express");
const cors = require("cors");
const dotEnv = require('dotenv');
dotEnv.config();
// const privateRoutes = require("../routes/private");
// const publicRoutes = require("../routes/public");
// const ondcRoutes = require("../routes/ondc");
const pramaanBppRoutes = require("../routes/pramaan_bpp");
const pramaanBppTestRoutes = require("../routes/pramaan_bpp_test");
var morgan = require('morgan')
const centralLogger = require('../config/logs-config');
const { connectDB } = require("../repository/pgConnection");
const { sequelize } = require("../models");  // NEW: Sequelize connection
const rTracer = require("cls-rtracer");
const { responseInterceptor, hstsHeaderEnabler } = require("../helpers/index");
const bodyParser = require("body-parser");
const generalConfigs = require("../config/general-configs");
const firebaseAdmin = require("firebase-admin");
const { getDatabase } = require("firebase-admin/database");
const { getFirestore } = require("firebase-admin/firestore");
const paymentConfigs = require("../config/payment-configs");
const { globalErrorHandler } = require("../middleware/errorHandler");
// const { createClient } = require("redis");
// const { createPrefixedRedis } = require("../helpers/index");
const gSheet = require("@googleapis/sheets");
const { sourcingPartnerConfigLoader } = require("../helpers/configLoader/sourcingPartnerLoader");
const {
  loanLeadConfigLoader
} = require("../integrations/loanLeads/DynamicConfigLoader");
require("body-parser-xml")(bodyParser);

// GCP Credentials (Optional)
let gcpServiceAccountCreds = null;
if (process.env.GCP_VISION_OCR_PROJ_private_key) {
  gcpServiceAccountCreds = `{
    "type": "${process.env.GCP_VISION_OCR_PROJ_type}",
    "project_id": "${process.env.GCP_VISION_OCR_PROJ_project_id}",
    "private_key_id": "${process.env.GCP_VISION_OCR_PROJ_private_key_id}",
    "private_key": "${ process.env.GCP_VISION_OCR_PROJ_private_key.replace(/\n/g, "\\n") }",
    "client_email": "${process.env.GCP_VISION_OCR_PROJ_client_email}",
    "client_id": "${process.env.GCP_VISION_OCR_PROJ_client_id}",
    "auth_uri": "${process.env.GCP_VISION_OCR_PROJ_auth_uri}",
    "token_uri": "${process.env.GCP_VISION_OCR_PROJ_token_uri}",
    "auth_provider_x509_cert_url": "${process.env.GCP_VISION_OCR_PROJ_auth_provider_x509_cert_url}",
    "client_x509_cert_url": "${process.env.GCP_VISION_OCR_PROJ_client_x509_cert_url}"
  }`;
}

// Firebase Credentials (Optional)
let firebaseServiceAccount = null;
const privateKey = process.env.FIREBASE_ADMIN_SDK_private_key;
if (privateKey) {
  firebaseServiceAccount = `{
    "type": "${process.env.FIREBASE_ADMIN_SDK_type}",
    "project_id": "${process.env.FIREBASE_ADMIN_SDK_project_id}",
    "private_key_id": "${process.env.FIREBASE_ADMIN_SDK_private_key_id}",
    "private_key": "${ privateKey.replace(/\n/g, "\\n") }",
    "client_email": "${process.env.FIREBASE_ADMIN_SDK_client_email}",
    "client_id": "${process.env.FIREBASE_ADMIN_SDK_client_id}",
    "auth_uri": "${process.env.FIREBASE_ADMIN_SDK_auth_uri}",
    "token_uri": "${process.env.FIREBASE_ADMIN_SDK_token_uri}",
    "auth_provider_x509_cert_url": "${process.env.FIREBASE_ADMIN_SDK_auth_provider_x509_cert_url}",
    "client_x509_cert_url": "${process.env.FIREBASE_ADMIN_SDK_client_x509_cert_url}"
  }`;
}
// const redisClient = createClient({ url: `redis://${process.env.CACHE_DB_USER}:${process.env.CACHE_DB_PASS}@${process.env.CACHE_DB_HOST}:${process.env.CACHE_DB_PORT}` });
// redisClient.on('error', err => centralLogger.error(`Redis Client Error: ${err.stack ? err.stack : err}`));

centralLogger.stream = {
  write: function (message, encoding) {
    centralLogger.info(message);
  },
};

let gSheetAuth = null;
if (gcpServiceAccountCreds) {
  gSheetAuth = new gSheet.auth.GoogleAuth({ credentials: JSON.parse(gcpServiceAccountCreds) , scopes: generalConfigs.gapiScopes});
}

try {
  (startDataSources = async () => {
    // SEQUELIZE ORM CONNECTION (NEW)
    try {
      await sequelize.authenticate();
      centralLogger.info('✓ Sequelize database connection authenticated');

      // Sync database schema without altering (migrations handle structure)
      await sequelize.sync({ alter: false, force: false });
      centralLogger.info('✓ Sequelize database synchronized');

      // Verify data integrity
      const { Transaction } = sequelize.models;
      const txnCount = await Transaction.count().catch(() => 0);
      centralLogger.info(`✓ Database ready: ${txnCount} transactions in system`);
    } catch (seqErr) {
      centralLogger.error('⚠ Sequelize initialization partial (continuing with raw pg):', seqErr.message);
    }

    // LEGACY DATABASE CONNECTION (KEPT FOR BACKWARD COMPATIBILITY)
    await connectDB();

    // Initialize Firebase if credentials provided
    if (firebaseServiceAccount) {
      global.firebaseAdminApp = firebaseAdmin.initializeApp({
        credential: firebaseAdmin.credential.cert(JSON.parse(firebaseServiceAccount)),
        databaseURL: process.env.FIREBASE_REALTIME_DB_URL
      });
      global.firebaseRealtimeDB = getDatabase();
      global.fireStoreDB = getFirestore();
      centralLogger.info('✓ Firebase initialized');
    } else {
      centralLogger.warn('⚠ Firebase credentials not provided - skipping Firebase initialization');
    }

    // Initialize Google Sheets if credentials provided
    if (gSheetAuth) {
      const gapiClient = await gSheetAuth.getClient();
      global.googleSheets = gSheet.sheets({ version: 'v4', auth: gapiClient });
      centralLogger.info('✓ Google Sheets API initialized');
    } else {
      centralLogger.warn('⚠ GCP credentials not provided - skipping Google Sheets');
    }

    centralLogger.info('✓ Database connection established');

  })();
} catch (err) {
  centralLogger.error("Unable to initiate all data sources:", err);
}

const initializeServer = (port) => {
  try {
    const server = express();
    
    /**
     * CRITICAL: Form CORS Middleware - MUST RUN FIRST
     * Ensures CORS headers survive the entire response pipeline and ngrok stripping
     * Re-applies headers right before response is sent
     */
    server.use((req, res, next) => {
      if (req.path.includes('/forms/')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('X-Frame-Options', 'ALLOWALL');
        
        // Re-apply headers just before sending to survive ngrok stripping
        const originalEnd = res.end;
        res.end = function(...args) {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('X-Frame-Options', 'ALLOWALL');
          return originalEnd.apply(res, args);
        };
      }
      next();
    });
    
    server.use(
      rTracer.expressMiddleware({
        useHeader: true,
        headerName: "debug-ref-id",
      })
    );

    server.use(responseInterceptor);
    // ⚠️ DISABLED: Global CORS middleware breaks signature verification on ONDC callbacks
    // CORS is now handled selectively on form endpoints only (GET/POST /forms/*)
    // server.use(cors());
    morgan.token('debugrefid', function (req, res) {
      return res.debugRefId || '-';
    });
    server.use(morgan(':debugrefid :method :url :status :response-time ms ', { "stream": centralLogger.stream }));
    server.use(express.urlencoded({ extended: true }));
    server.use(hstsHeaderEnabler);
    server.use(express.json({ extended: false, limit: "20mb" }));
    server.use(express.text({ type: "*/xml" }));

    // Serve static files (HTML forms, CSS, images)
    server.use(express.static(require('path').join(__dirname, '../public')));

    // OPTIONS handler for form routes (CORS preflight)
    server.options('/forms/:formName', (req, res) => {
      res.header("Access-Control-Allow-Origin", "*");
      res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.header("X-Frame-Options", "ALLOWALL");
      res.status(200).end();
    });

    // Form routes - serve HTML files (with CORS support for workbench)
    server.get('/forms/:formName', (req, res) => {
      // Add CORS headers for workbench iframe access
      res.header("Access-Control-Allow-Origin", "*");
      res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.header("X-Frame-Options", "ALLOWALL");
      
      const formName = req.params.formName;
      const formPath = require('path').join(__dirname, '../public/forms', formName);
      res.sendFile(formPath, (err) => {
        if (err) {
          centralLogger.error(`Form not found: ${formName}`, err);
          res.status(404).json({ error: 'Form not found' });
        }
      });
    });

    // Root redirect to index
    server.get('/', (req, res) => {
      res.redirect('/forms/index.html');
    });

    // server.use("/ondc", ondcRoutes);
    server.use("/ondc", pramaanBppRoutes);
    server.use("/ondc/ondc", pramaanBppRoutes);
    server.use("/ondc-test", pramaanBppTestRoutes);  // Test routes with mock Fatakpay

    // Error handling middleware (must be last)
    server.use(globalErrorHandler);

    server.get('/health', (req, res) => {
      res.status(200).send('OK');
    });
    server.get('/ready', (req, res) => {
      res.status(200).send('OK');
    });

    server.listen(port, () =>
      centralLogger.info(`Server instance listening @port: ${port}`)
    );
    return server;
  } catch (err) {
    centralLogger.info("Unable to initialize server:", err);
  }
};

module.exports = initializeServer(generalConfigs.serverPort);
