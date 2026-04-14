/**
 * Comprehensive Error Handling Middleware
 * Converts errors to ONDC-compliant error responses
 */

const centralLogger = require('../config/logs-config');

/**
 * Send ONDC NACK response (negative acknowledgment)
 */
const sendOndcNack = (res, error_code, error_message) => {
  return res.status(400).json({
    message: {
      ack: {
        status: "NACK"
      },
      error: {
        code: error_code,
        message: error_message
      }
    }
  });
};

/**
 * Global error handler middleware
 * Must be the last middleware in the stack
 */
const globalErrorHandler = (err, req, res, next) => {
  centralLogger.error({
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
    body: req.body
  });

  // Parse error and determine ONDC error code
  const errorCode = err.code || 'INTERNAL_ERROR';
  const errorMessage = err.message || 'An internal error occurred';

  // Don't send errors to client if headers already sent
  if (res.headersSent) {
    return next(err);
  }

  // Send ONDC NACK response
  sendOndcNack(res, errorCode, errorMessage);
};

/**
 * Async route wrapper - catches Promise rejections
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/**
 * Validation error handler
 */
const validationErrorHandler = (errors) => {
  const messages = errors.map(err => `${err.field}: ${err.message}`);
  return {
    code: 'VALIDATION_ERROR',
    message: messages.join('; ')
  };
};

/**
 * Database error handler
 */
const databaseErrorHandler = (err) => {
  centralLogger.error('Database error:', err);
  
  if (err.code === '23505') { // Unique constraint violation
    return {
      code: 'DUPLICATE_RECORD',
      message: 'Record with this ID already exists'
    };
  }
  
  if (err.code === '23503') { // Foreign key violation
    return {
      code: 'INVALID_REFERENCE',
      message: 'Referenced record not found'
    };
  }

  return {
    code: 'DATABASE_ERROR',
    message: 'Database operation failed'
  };
};

/**
 * Fatakpay API error handler
 */
const fatakpayErrorHandler = (err) => {
  const errorDetails = {
    status: err.response?.status,
    statusText: err.response?.statusText,
    data: err.response?.data,
    message: err.message
  };
  
  centralLogger.error('Fatakpay API error:', JSON.stringify(errorDetails, null, 2));
  console.error('[FatakpayErrorHandler]', JSON.stringify(errorDetails, null, 2));
  
  const responseData = err.response?.data;
  
  if (err.response?.status === 401) {
    return {
      code: 'FATAKPAY_AUTH_FAILED',
      message: responseData?.message || 'Failed to authenticate with Fatakpay'
    };
  }

  if (err.response?.status === 400) {
    // Extract error details from FatakPay response
    const errorMessage = responseData?.message || 
                         (Array.isArray(responseData?.message) ? responseData.message.join('; ') : '') ||
                         'Invalid request to Fatakpay';
    return {
      code: 'FATAKPAY_INVALID_REQUEST',
      message: errorMessage
    };
  }

  if (err.response?.status >= 500) {
    return {
      code: 'FATAKPAY_SERVER_ERROR',
      message: responseData?.message || 'Fatakpay server error'
    };
  }

  return {
    code: 'FATAKPAY_SERVICE_ERROR',
    message: responseData?.message || err.message || 'Fatakpay service returned an error'
  };
};

/**
 * ONDC request validation
 */
const validateOndcRequest = (req, res, next) => {
  const { context, message } = req.body;

  if (!context) {
    return sendOndcNack(res, 'INVALID_REQUEST', 'Missing context in request');
  }

  if (!context.transaction_id) {
    return sendOndcNack(res, 'INVALID_REQUEST', 'Missing transaction_id in context');
  }

  if (!context.message_id) {
    return sendOndcNack(res, 'INVALID_REQUEST', 'Missing message_id in context');
  }

  next();
};

module.exports = {
  globalErrorHandler,
  asyncHandler,
  sendOndcNack,
  validationErrorHandler,
  databaseErrorHandler,
  fatakpayErrorHandler,
  validateOndcRequest
};
