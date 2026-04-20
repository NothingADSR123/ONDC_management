/**
 * Core helper utilities and middleware
 */

const centralLogger = require('../config/logs-config');

/**
 * Response interceptor middleware
 * Standardizes all API responses to a consistent format
 */
const responseInterceptor = (req, res, next) => {
  // Store the original send function
  const originalSend = res.send;
  const originalJson = res.json;

  // Override json method
  res.json = function(data) {
    // Attach debug info if available
    const debugRefId = req.id || res.debugRefId || 'N/A';
    
    // Log response
    centralLogger.info(`[${debugRefId}] Response: ${res.statusCode} - ${req.method} ${req.path}`);

    // Call original json method
    return originalJson.call(this, data);
  };

  // Override send method
  res.send = function(data) {
    const debugRefId = req.id || res.debugRefId || 'N/A';
    centralLogger.info(`[${debugRefId}] Response: ${res.statusCode} - ${req.method} ${req.path}`);
    return originalSend.call(this, data);
  };

  next();
};

/**
 * HSTS (HTTP Strict Transport Security) Header Enabler
 * Enforces HTTPS in production environments
 * IMPORTANT: Allows form endpoints to load in iframes/CORS for workbench
 */
const hstsHeaderEnabler = (req, res, next) => {
  // Only enforce HSTS in production
  if (process.env.NODE_ENV === 'production') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains; preload'
    );
  }

  // Additional security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  
  // Check if this is a form endpoint - allow iframe loading for workbench
  const isFormEndpoint = req.path.includes('/forms/');
  if (isFormEndpoint) {
    res.setHeader('X-Frame-Options', 'ALLOWALL');
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    res.setHeader('X-Frame-Options', 'DENY');
  }
  
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  next();
};

/**
 * Global error handler middleware
 */
const errorHandler = (err, req, res, next) => {
  const debugRefId = req.id || res.debugRefId || 'N/A';
  
  centralLogger.error(`[${debugRefId}] Error: ${err.message}`, err);

  // Default error response
  const statusCode = err.statusCode || 500;
  const errorResponse = {
    success: false,
    message: err.message || 'Internal Server Error',
    debugRefId,
    timestamp: new Date().toISOString()
  };

  // Add stack trace in development
  if (process.env.NODE_ENV === 'development') {
    errorResponse.stack = err.stack;
  }

  res.status(statusCode).json(errorResponse);
};

/**
 * Request validator middleware factory
 */
const validateRequest = (schema) => {
  return (req, res, next) => {
    try {
      // Basic validation - can be extended with Joi/Yup
      if (req.body && typeof schema === 'object') {
        Object.keys(schema).forEach(key => {
          if (schema[key].required && !req.body[key]) {
            throw new ValidationError(`Required field missing: ${key}`);
          }
        });
      }
      next();
    } catch (err) {
      errorHandler(err, req, res, next);
    }
  };
};

/**
 * Custom error classes
 */
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

class AuthenticationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthenticationError';
    this.statusCode = 401;
  }
}

class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
    this.statusCode = 404;
  }
}

class InternalServerError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InternalServerError';
    this.statusCode = 500;
  }
}

module.exports = {
  responseInterceptor,
  hstsHeaderEnabler,
  errorHandler,
  validateRequest,
  ValidationError,
  AuthenticationError,
  NotFoundError,
  InternalServerError
};
