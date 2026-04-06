process.on("uncaughtException",(err)=>{console.log(err)})
const express = require("express");
const cors = require("cors");
const dotEnv = require('dotenv');
dotEnv.config();
// const privateRoutes = require("../routes/private");
// const publicRoutes = require("../routes/public");
// const ondcRoutes = require("../routes/ondc");
const pramaanBppRoutes = require("../routes/pramaan_bpp");
var morgan = require('morgan')
const centralLogger = require('../config/logs-config');
const { connectDB } = require("../repository/pgConnection");
const rTracer = require("cls-rtracer");
const { responseInterceptor, hstsHeaderEnabler } = require("../helpers/index");
const bodyParser = require("body-parser");
const generalConfigs = require("../config/general-configs");
const firebaseAdmin = require("firebase-admin");
const { getDatabase } = require("firebase-admin/database");
const { getFirestore } = require("firebase-admin/firestore");
const paymentConfigs = require("../config/payment-configs");
// const { createClient } = require("redis");
// const { createPrefixedRedis } = require("../helpers/index");
const gSheet = require("@googleapis/sheets");
const { sourcingPartnerConfigLoader } = require("../helpers/configLoader/sourcingPartnerLoader");
const {
  loanLeadConfigLoader
} = require("../integrations/loanLeads/DynamicConfigLoader");
require("body-parser-xml")(bodyParser);

let gcpServiceAccountCreds = `{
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

const privateKey = process.env.FIREBASE_ADMIN_SDK_private_key;
let firebaseServiceAccount = `{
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
// const redisClient = createClient({ url: `redis://${process.env.CACHE_DB_USER}:${process.env.CACHE_DB_PASS}@${process.env.CACHE_DB_HOST}:${process.env.CACHE_DB_PORT}` });
// redisClient.on('error', err => centralLogger.error(`Redis Client Error: ${err.stack ? err.stack : err}`));

centralLogger.stream = {
  write: function (message, encoding) {
    centralLogger.info(message);
  },
};

const gSheetAuth = new gSheet.auth.GoogleAuth({ credentials: JSON.parse(gcpServiceAccountCreds) , scopes: generalConfigs.gapiScopes});
try {
  (startDataSources = async () => {
    await connectDB();
    global.firebaseAdminApp = firebaseAdmin.initializeApp({
      credential: firebaseAdmin.credential.cert(JSON.parse(firebaseServiceAccount)),
      databaseURL: process.env.FIREBASE_REALTIME_DB_URL
    });
    global.firebaseRealtimeDB = getDatabase();
    global.fireStoreDB = getFirestore();
    // await redisClient.connect();
    // global.redisClient = createPrefixedRedis(redisClient, process.env.REDIS_KEY_PREFIX);
    // await loanLeadConfigLoader();
    const gapiClient = await gSheetAuth.getClient();
    global.googleSheets = gSheet.sheets({ version: 'v4', auth: gapiClient });
    centralLogger.info('All Data sources initiated successfully');

  })();
} catch (err) {
  centralLogger.error("Unable to initiate all data sources:", err);
}

const initializeServer = (port) => {
  try {
    const server = express();
    server.use(
      rTracer.expressMiddleware({
        useHeader: true,
        headerName: "debug-ref-id",
      })
    );

    server.use(responseInterceptor);
    server.use(cors());
    morgan.token('debugrefid', function (req, res) {
      return res.debugRefId || '-';
    });
    server.use(morgan(':debugrefid :method :url :status :response-time ms ', { "stream": centralLogger.stream }));
    server.use(express.urlencoded({ extended: true }));
    server.use(hstsHeaderEnabler);
    server.use(express.json({ extended: false, limit: "20mb" }));
    server.use(express.text({ type: "*/xml" }));
    // server.use("/ondc", ondcRoutes);
    server.use("/ondc", pramaanBppRoutes);

    server.get('/_ah/health', (req, res) => {
      res.status(200).send('OK');
    });
    server.get('/_ah/ready', (req, res) => {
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