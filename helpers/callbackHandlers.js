/**
 * Callback Handlers
 * Processes callbacks from external services (Digilocker, Razorpay, E-sign)
 */

const TransactionRepository = require('../repository/TransactionRepository');
const SubmissionRepository = require('../repository/SubmissionRepository');
const EmandateRepository = require('../repository/EmandateRepository');
const BankDetailsRepository = require('../repository/BankDetailsRepository');
const { createAuthHeaders } = require('../helpers/ondc_auth');
const axios = require('axios');

/**
 * Handle Digilocker KYC Callback
 * Called when user completes KYC on Digilocker platform
 */
const handleDigilockerCallback = async (req, res) => {
    try {
        const { code, state } = req.query;

        if (!code || !state) {
            return res.status(400).json({
                success: false,
                message: 'Missing code or state parameter'
            });
        }

        console.log(`✓ Digilocker callback received - state: ${state}, code: ${code}`);

        // Get transaction by the state (which was passed as transaction_id earlier)
        // Note: In real implementation, you should look up using state properly
        // For now, we parse from the callback
        
        // Update transaction status
        const transaction = await TransactionRepository.updateStage(state, 'KYC_COMPLETED');

        // Update submission with KYC callback response
        if (transaction) {
            const submission = {
                transaction_id: state,
                form_type: 'kyc_callback',
                form_data: { code, state, completed: true }
            };
            await SubmissionRepository.create(`SUB_KYC_${Date.now()}`, submission);
        }

        console.log(`✓ KYC marked as completed for transaction: ${state}`);

        // Return success
        return res.status(200).json({
            success: true,
            message: 'KYC completed successfully',
            data: { transaction_id: state }
        });
    } catch (error) {
        console.error('❌ Digilocker callback error:', error.message);
        return res.status(500).json({
            success: false,
            message: 'Callback processing failed',
            error: error.message
        });
    }
};

/**
 * Handle E-Nach/Emandate Callback from Razorpay
 * Called when user completes E-nach authorization
 */
const handleEmandateCallback = async (req, res) => {
    try {
        const { razorpay_order_id, razorpay_payment_id, razorpay_signature, customer_id } = req.body;

        if (!razorpay_order_id || !razorpay_signature || !customer_id) {
            return res.status(400).json({
                success: false,
                message: 'Missing required callback parameters'
            });
        }

        console.log(`✓ E-Mandate callback received - order: ${razorpay_order_id}`);

        // Find emandate record by order_id
        const emandate = await EmandateRepository.findByOrderId(razorpay_order_id);

        if (!emandate) {
            console.warn(`⚠ E-Mandate record not found for order: ${razorpay_order_id}`);
            return res.status(404).json({
                success: false,
                message: 'E-Mandate order not found'
            });
        }

        // Update emandate with callback data
        await EmandateRepository.updateFromCallback(emandate.application_code, {
            mrn: req.body.mrn || null,
            emandate_status: 'AUTHORIZED',
            razorpay_signature,
            razorpay_event_id: req.body.razorpay_event_id || razorpay_payment_id
        });

        // Update transaction stage
        const transaction = await TransactionRepository.findByApplicationCode(emandate.application_code);
        if (transaction) {
            await TransactionRepository.updateStage(transaction.transaction_id, 'MANDATE_AUTHORIZED');
        }

        console.log(`✓ E-Mandate authorized for application: ${emandate.application_code}`);

        // Record callback in submissions for audit
        const submission = {
            transaction_id: transaction?.transaction_id,
            form_type: 'emandate_callback',
            form_data: {
                razorpay_order_id,
                razorpay_payment_id,
                razorpay_signature,
                customer_id,
                mrn: req.body.mrn || null,
                authorized: true
            }
        };

        if (transaction) {
            await SubmissionRepository.create(`SUB_EMANDATE_${Date.now()}`, submission);
        }

        return res.status(200).json({
            success: true,
            message: 'E-Mandate authorized successfully',
            data: { application_code: emandate.application_code }
        });
    } catch (error) {
        console.error('❌ E-Mandate callback error:', error.message);
        return res.status(500).json({
            success: false,
            message: 'Callback processing failed',
            error: error.message
        });
    }
};

/**
 * Handle E-Sign Callback
 * Called when user completes document signing
 */
const handleEsignCallback = async (req, res) => {
    try {
        const { application_code, signed_doc_url, txn_ref, status } = req.body;

        if (!application_code || !status) {
            return res.status(400).json({
                success: false,
                message: 'Missing required callback parameters'
            });
        }

        console.log(`✓ E-Sign callback received - application: ${application_code}, status: ${status}`);

        // Get transaction
        const transaction = await TransactionRepository.findByApplicationCode(application_code);

        if (!transaction) {
            return res.status(404).json({
                success: false,
                message: 'Application not found'
            });
        }

        // Update transaction stage based on callback status
        if (status === 'signed' || status === 'SIGNED') {
            await TransactionRepository.updateStage(transaction.transaction_id, 'ESIGN_COMPLETED');
        } else {
            await TransactionRepository.updateStage(transaction.transaction_id, 'ESIGN_FAILED');
        }

        // Record callback in submissions
        const submission = {
            transaction_id: transaction.transaction_id,
            form_type: 'esign_callback',
            form_data: {
                application_code,
                signed_doc_url,
                txn_ref,
                status,
                completed: status === 'signed' || status === 'SIGNED'
            }
        };

        await SubmissionRepository.create(`SUB_ESIGN_${Date.now()}`, submission);

        console.log(`✓ E-Sign processed for application: ${application_code}`);

        return res.status(200).json({
            success: true,
            message: 'E-Sign callback processed successfully',
            data: { application_code, status }
        });
    } catch (error) {
        console.error('❌ E-Sign callback error:', error.message);
        return res.status(500).json({
            success: false,
            message: 'Callback processing failed',
            error: error.message
        });
    }
};

module.exports = {
    handleDigilockerCallback,
    handleEmandateCallback,
    handleEsignCallback
};
