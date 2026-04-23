/**
 * Validation Middleware & Utilities
 * Input validation for forms and ONDC requests
 */

const validateEmail = (email) => {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(email);
};

const validatePAN = (pan) => {
    const re = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    return re.test(pan.toUpperCase());
};

const validateMobile = (mobile) => {
    const re = /^[6-9]\d{9}$/;
    return re.test(mobile);
};

const validatePincode = (pincode) => {
    const re = /^\d{6}$/;
    return re.test(pincode);
};

const validateIFSC = (ifsc) => {
    const re = /^[A-Z]{4}0[A-Z0-9]{6}$/;
    return re.test(ifsc.toUpperCase());
};

const validateAccountNumber = (account) => {
    return account && account.length >= 9 && account.length <= 18;
};

const validateDOB = (dob) => {
    // Handle YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
        const date = new Date(dob);
        return date instanceof Date && !isNaN(date);
    }
    // Handle DD/MM/YYYY or DD-MM-YYYY
    if (/^\d{2}[\/-]\d{2}[\/-]\d{4}$/.test(dob)) {
        const parts = dob.split(/[\/-]/);
        const isoDob = `${parts[2]}-${parts[1]}-${parts[0]}`;
        const date = new Date(isoDob);
        return date instanceof Date && !isNaN(date);
    }
    return false;
};

/**
 * Validate Lead Form
 */
const validateLeadForm = (data) => {
    const errors = [];

    // Use contactNumber if provided, otherwise use mobile
    const mobile = data.contactNumber || data.mobile;
    if (!mobile || !validateMobile(mobile)) {
        errors.push('Invalid mobile number (10 digits, starts with 6-9)');
    }

    // Handle both full_name and first_name/last_name
    if (data.full_name) {
        const [firstName, ...lastNameParts] = data.full_name.trim().split(' ');
        if (!firstName || firstName.length === 0) {
            errors.push('First name is required');
        }
    } else {
        if (!data.first_name || data.first_name.trim().length === 0) {
            errors.push('First name is required');
        }
        if (!data.last_name || data.last_name.trim().length === 0) {
            errors.push('Last name is required');
        }
    }

    // Use personalemail if provided, otherwise use email
    const email = data.personalemail || data.email;
    if (!email || !validateEmail(email)) {
        errors.push('Invalid email address');
    }

    if (!data.pan || !validatePAN(data.pan)) {
        errors.push('Invalid PAN format (e.g., ABCPQ1234A)');
    }

    if (!data.dob || !validateDOB(data.dob)) {
        errors.push('Invalid date of birth (YYYY-MM-DD format)');
    }

    if (!data.pincode || !validatePincode(data.pincode)) {
        errors.push('Invalid pincode (6 digits)');
    }

    if (!data.income || isNaN(data.income) || data.income <= 0) {
        errors.push('Invalid income amount');
    }

    // Handle both employmentType and employment_type
    const employmentType = data.employmentType || data.employment_type;
    if (!employmentType) {
        errors.push('Employment type is required');
    }

    return {
        valid: errors.length === 0,
        errors: errors
    };
};

/**
 * Validate Bank Form
 */
const validateBankForm = (data) => {
    const errors = [];

    // Handle both account_no and account_number
    const accountNo = data.account_no || data.account_number;
    if (!accountNo || !validateAccountNumber(accountNo)) {
        errors.push('Invalid bank account number');
    }

    // Handle both ifsc_code and ifsc
    const ifscCode = data.ifsc_code || data.ifsc;
    if (!ifscCode || !validateIFSC(ifscCode)) {
        errors.push('Invalid IFSC code (e.g., HDFC0001234)');
    }

    if (!data.bank_name) {
        errors.push('Bank name is required');
    }

    return {
        valid: errors.length === 0,
        errors: errors
    };
};

/**
 * Validate Consent Form
 */
const validateConsentForm = (data) => {
    const errors = [];

    if (data.consent_for_loan_agreement !== true) {
        errors.push('Loan agreement consent is required');
    }

    if (data.consent_for_kfs !== true) {
        errors.push('KFS consent is required');
    }

    if (data.consent_for_sanction !== true) {
        errors.push('Sanction consent is required');
    }

    return {
        valid: errors.length === 0,
        errors: errors
    };
};

/**
 * Validate ONDC /search request
 */
const validateSearchRequest = (req) => {
    const errors = {};
    const { context } = req.body;

    if (!context) errors.context = 'Context is required';
    if (!context?.transaction_id) errors.transaction_id = 'transaction_id is required';
    if (!context?.bap_id) errors.bap_id = 'bap_id is required';
    if (!context?.bap_uri) errors.bap_uri = 'bap_uri is required';
    if (context?.action !== 'search') errors.action = 'action must be "search"';

    return Object.keys(errors).length > 0 ? errors : null;
};

/**
 * Validate ONDC /select request
 */
const validateSelectRequest = (req) => {
    const errors = {};
    const { context, message } = req.body;

    if (!context) errors.context = 'Context is required';
    if (!message) errors.message = 'Message is required';

    const submission_id = message?.order?.items?.[0]?.xinput?.form_response?.submission_id;
    if (!submission_id) errors.submission_id = 'submission_id is required in form_response';

    return Object.keys(errors).length > 0 ? errors : null;
};

/**
 * Validate ONDC /init request
 */
const validateInitRequest = (req) => {
    const errors = {};
    const { context, message } = req.body;

    if (!context) errors.context = 'Context is required';
    if (!message) errors.message = 'Message is required';

    const submission_id = message?.order?.items?.[0]?.xinput?.form_response?.submission_id;
    if (!submission_id) errors.submission_id = 'submission_id is required in form_response';

    return Object.keys(errors).length > 0 ? errors : null;
};

/**
 * Validate ONDC /confirm request
 */
const validateConfirmRequest = (req) => {
    const errors = {};
    const { context, message } = req.body;

    if (!context) errors.context = 'Context is required';
    if (!message) errors.message = 'Message is required';

    const submission_id = message?.order?.items?.[0]?.xinput?.form_response?.submission_id;
    if (!submission_id) errors.submission_id = 'submission_id is required in form_response';

    return Object.keys(errors).length > 0 ? errors : null;
};

/**
 * Validate ONDC /status request
 */
const validateStatusRequest = (req) => {
    const errors = {};
    const { context, message } = req.body;

    if (!context) errors.context = 'Context is required';
    if (!message) errors.message = 'Message is required';
    if (!message?.order?.id) errors.order_id = 'order.id is required';

    return Object.keys(errors).length > 0 ? errors : null;
};

module.exports = {
    validateEmail,
    validatePAN,
    validateMobile,
    validatePincode,
    validateIFSC,
    validateAccountNumber,
    validateDOB,
    validateLeadForm,
    validateBankForm,
    validateConsentForm,
    validateSearchRequest,
    validateSelectRequest,
    validateInitRequest,
    validateConfirmRequest,
    validateStatusRequest
};
