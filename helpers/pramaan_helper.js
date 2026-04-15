"use strict";

const axios = require("axios");
const { createAuthHeaders } = require("./ondc_auth");
const centralLogger = require("../config/logs-config");

/**
 * ONDC Protocol Helper Functions
 * Handles all external API calls and ONDC-specific utilities
 */

/**
 * Send ONDC ACK response
 * @param {object} res - Express response object
 * @returns {void}
 */
const ack = (res) => {
  res.status(200).json({ message: { ack: { status: "ACK" } } });
};

/**
 * Send ONDC Callback with Authentication
 * Sends callback to BAP with proper ONDC auth headers
 * @param {string} bppUri - Recipient URI for callback
 * @param {string} action - ONDC action (on_search, on_select, etc)
 * @param {object} context - ONDC context object
 * @param {object} message - Callback message payload
 * @returns {Promise<object|null>} Response from callback endpoint or null on error
 */
async function sendOndcCallback(bppUri, action, context, message) {
  const fullPayload = {
    context: { ...context, action, timestamp: new Date().toISOString() },
    message
  };

  const url = `${bppUri}/${action}`;
  const payloadString = JSON.stringify(fullPayload);

  try {
    // Get ONDC auth headers
    const headers = await createAuthHeaders({
      payload: payloadString,
      subscriberId: process.env.BPP_ID,
      uniqueKeyId: process.env.ONDC_UNIQUE_KEY_ID,
      signingPrivateKeyB64: process.env.ONDC_SIGNING_PRIVATE_KEY_BASE64
    });

    // Send callback with auth headers
    const response = await axios.post(url, payloadString, {
      headers: { ...headers, "Content-Type": "application/json" },
      timeout: 30000,
      validateStatus: () => true // Don't throw on any status code
    });

    centralLogger.info(
      `[Callback] ${action} sent to ${bppUri} - Status: ${response.status}`
    );
    return response;
  } catch (err) {
    centralLogger.error(
      `[Callback] Failed to send ${action} to ${bppUri}:`,
      err.message
    );
    // Log but don't throw - callback failures shouldn't crash the server
    return null;
  }
}

/**
 * Send ONDC NACK (error) response
 * @param {object} res - Express response object
 * @param {string} code - Error code
 * @param {string} message - Error message
 * @returns {void}
 */
const nack = (res, code, message) => {
  res.status(200).json({
    message: {
      ack: { status: "NACK" },
      error: { type: code, message }
    }
  });
};

module.exports = {
  ack,
  nack,
  sendOndcCallback
};
