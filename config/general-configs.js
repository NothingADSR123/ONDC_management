/**
 * General application configuration
 * Environment-specific settings and constants
 */

module.exports = {
  // Server Configuration
  serverPort: process.env.SERVER_PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isDevelopment: process.env.NODE_ENV === 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isStaging: process.env.NODE_ENV === 'staging',

  // Database Configuration
  database: {
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'fatakpay_ondc',
    maxConnections: process.env.DB_MAX_CONNECTIONS || 10,
    connectionTimeout: process.env.DB_CONNECTION_TIMEOUT || 5000,
    idleTimeout: process.env.DB_IDLE_TIMEOUT || 30000,
  },

  // ONDC Configuration
  ondc: {
    bppId: process.env.BPP_ID,
    bppUri: process.env.BPP_URI,
    uniqueKeyId: process.env.ONDC_UNIQUE_KEY_ID,
    signingPrivateKeyB64: process.env.ONDC_SIGNING_PRIVATE_KEY_BASE64,
    defaultTTL: process.env.ONDC_DEFAULT_TTL || 'PT30M',
    protocolVersion: '2.0.2',
    domain: 'ONDC:FIS12',
  },

  // Fatakpay Configuration
  fatakpay: {
    baseUrl: process.env.FATAK_API_BASE_URL || 'https://uatonboardingapi.fatakpay.com',
    clientId: process.env.FATAK_CLIENT_ID,
    clientSecret: process.env.FATAK_CLIENT_SECRET,
    lspId: process.env.FATAK_LSP_ID || 64,
    tokenTTL: 3600,
  },

  // Firebase Configuration
  firebase: {
    projectId: process.env.FIREBASE_ADMIN_SDK_project_id,
    realtimeDatabaseUrl: process.env.FIREBASE_REALTIME_DB_URL,
  },

  // GCP Configuration
  gcp: {
    projectId: process.env.GCP_VISION_OCR_PROJ_project_id,
  },

  // Redis/Cache Configuration
  cache: {
    host: process.env.CACHE_DB_HOST || 'localhost',
    port: process.env.CACHE_DB_PORT || 6379,
    user: process.env.CACHE_DB_USER,
    password: process.env.CACHE_DB_PASS,
    keyPrefix: process.env.REDIS_KEY_PREFIX || 'fatakpay:',
    enabled: process.env.CACHE_ENABLED === 'true',
  },

  // Google Sheets Configuration
  googleSheets: {
    scopes: [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive'
    ],
    gapiScopes: [
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/drive'
    ]
  },

  // API Configuration
  api: {
    defaultTimeout: process.env.API_TIMEOUT || 30000,
    maxRetries: process.env.API_MAX_RETRIES || 3,
    retryDelay: process.env.API_RETRY_DELAY || 1000,
  },

  // Security Configuration
  security: {
    jwtSecret: process.env.JWT_SECRET,
    corsOrigins: (process.env.CORS_ORIGINS || '*').split(','),
    rateLimitWindowMs: process.env.RATE_LIMIT_WINDOW || 15 * 60 * 1000,
    rateLimitMaxRequests: process.env.RATE_LIMIT_MAX_REQUESTS || 100,
  },

  // Logging Configuration
  logging: {
    level: process.env.LOG_LEVEL || 'info',
    format: process.env.LOG_FORMAT || 'json',
    maxFileSize: process.env.LOG_MAX_FILE_SIZE || '10m',
    maxFiles: process.env.LOG_MAX_FILES || 10,
  },

  // Application Metadata
  app: {
    name: 'FatakPay ONDC Management',
    version: '1.0.0',
    description: 'ONDC Microservice for Loan Processing'
  }
};
