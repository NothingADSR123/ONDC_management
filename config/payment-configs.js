/**
 * Payment and Razorpay configuration
 */

module.exports = {
  // Razorpay Configuration
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
    mode: process.env.RAZORPAY_MODE || 'test',
    apiUrl: process.env.RAZORPAY_MODE === 'live' 
      ? 'https://api.razorpay.com/v1'
      : 'https://api.razoryay.com/v1'
  },

  // E-Mandate Configuration
  emandate: {
    enabled: process.env.EMANDATE_ENABLED === 'true',
    maxAmount: process.env.EMANDATE_MAX_AMOUNT || 100000,
    defaultValidity: process.env.EMANDATE_DEFAULT_VALIDITY || 'UNTIL_CANCELLED',
    types: ['netbanking', 'debit_card', 'upi'],
  },

  // E-Sign Configuration
  esign: {
    enabled: process.env.ESIGN_ENABLED === 'true',
    provider: process.env.ESIGN_PROVIDER || 'e-mudhra',
    callbackUrl: process.env.ESIGN_CALLBACK_URL,
  },

  // Digilocker Configuration
  digilocker: {
    enabled: process.env.DIGILOCKER_ENABLED === 'true',
    apiUrl: process.env.DIGILOCKER_API_URL || 'https://api.digitallocker.gov.in',
    clientId: process.env.DIGILOCKER_CLIENT_ID,
  },

  // Payment Methods
  paymentMethods: {
    upi: { enabled: true, fee: 0 },
    netbanking: { enabled: true, fee: 0 },
    debitCard: { enabled: true, fee: 0 },
    emandate: { enabled: true, fee: 0 },
  },

  // Disbursement Configuration
  disbursement: {
    enabled: process.env.DISBURSEMENT_ENABLED === 'true',
    maxAmount: process.env.DISBURSEMENT_MAX_AMOUNT || 500000,
    settlementTime: process.env.SETTLEMENT_TIME || 'T+1',
  }
};
