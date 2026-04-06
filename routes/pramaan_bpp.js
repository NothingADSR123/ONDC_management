"use strict";

const express = require("express");
require("dotenv").config();
const axios = require("axios");
const crypto = require("crypto");
const fatakService = require("../services/fatakpay_service");
const { createAuthHeaders } = require("../helpers/ondc_auth");

const router = express.Router();
router.use(express.urlencoded({ extended: true }));
router.use(express.json());

const BPP_ID = process.env.BPP_ID;
const BPP_URI = process.env.BPP_URI;

/**
 * In-memory store for tracking the journey state.
 * Maps submission_id -> { appCode, transaction_id, step, terms, bank_ready }
 */
const submissionStore = new Map();

/**
 * Utility: Immediate ACK for ONDC protocol compliance
 */
const ack = (res) => res.status(200).json({ message: { ack: { status: "ACK" } } });

/**
 * Steps 1 & 2: /search & /on_search
 * BPP provides the catalog and the URL for the first form.
 */
router.post("/search", async (req, res) => {
    try {
        const searchReq = req.body;
        ack(res);

        const { transaction_id, message_id, bap_id, bap_uri } = searchReq.context;
        
        const onSearchPayload = {
            context: {
                domain: "ONDC:FIS12",
                action: "on_search",
                version: "2.0.3",
                transaction_id,
                message_id,
                bap_id,
                bap_uri,
                bpp_id: BPP_ID,
                bpp_uri: BPP_URI,
                timestamp: new Date().toISOString(),
                ttl: "PT15M"
            },
            message: {
                catalog: {
                    descriptor: { name: "FatakPay Loan Catalog" },
                    providers: [{
                        id: "FATAKPAY_PROV_1",
                        descriptor: { name: "FatakPay" },
                        items: [{
                            id: "ITEM_PERSONAL_LOAN_001",
                            descriptor: { code: "PERSONAL_LOAN", name: "Personal Loan" },
                            xinput: {
                                form: {
                                    id: "lead_form", // Step 3 Form ID
                                    mime_type: "text/html",
                                    url: `${BPP_URI}/forms/personal-loan?transaction_id=${transaction_id}`
                                },
                                required: true
                            }
                        }]
                    }]
                }
            }
        };

        await sendOndcCallback(bap_uri, "on_search", onSearchPayload);
    } catch (err) {
        console.error("Step 2 Error:", err.message);
    }
});

/**
 * Steps 3, 6, 9, 12, 15, 18: Form Submissions
 * Transitions the borrower through the journey stages.
 */
router.post("/forms/submit", async (req, res) => {
    const { formId, transaction_id, old_submission_id } = req.body;
    const submission_id = `SUB_${crypto.randomUUID()}`;

    try {
        await fatakService.generateToken(); // [cite: 69]

        if (formId === "lead_form") { // Step 3
            const lead = await fatakService.leadPunch({ // [cite: 165]
                mobile: req.body.contactNumber,
                first_name: req.body.full_name.split(' ')[0],
                last_name: req.body.full_name.split(' ')[1] || 'User',
                pan: req.body.pan,
                email: req.body.personalemail,
                user_entered_pincode: req.body.pincode,
                dob: req.body.dob,
                employment_type_id: req.body.employmentType === 'salaried' ? 'Salaried' : 'Self Employed',
                monthly_income: req.body.income,
                type_of_residence: 1,
                preferred_loan_amount: 1, 
                loan_purpose: 5,
                product_id: "285",
                product_type: "EMI",
                consent_for_cibil_and_ckyc: "True"
            });
            submissionStore.set(submission_id, { appCode: lead.data.application_code, transaction_id }); // [cite: 196]
        } 
        else if (formId === "kyc_form") { // Step 6
            const session = submissionStore.get(old_submission_id);
            submissionStore.set(submission_id, { ...session, kyc_done: true });
        }
        else if (formId === "loan_customization") { // Steps 9 & 12
            const session = submissionStore.get(old_submission_id);
            const terms = await fatakService.getProposedLoan(session.appCode); // [cite: 397]
            submissionStore.set(submission_id, { ...session, terms: terms.data });
        }
        else if (formId === "bank_details") { // Steps 15 & 18
            const session = submissionStore.get(old_submission_id);
            await fatakService.verifyIFSC(req.body.ifsc); // [cite: 1045]
            await fatakService.saveAdditionalDetails({ // [cite: 882]
                application_code: session.appCode,
                bank_details: {
                    account_no: req.body.account_no,
                    confirm_account_no: req.body.account_no,
                    bank_name: req.body.bank_name,
                    account_type: "Savings",
                    ifsc_code: req.body.ifsc
                },
                nominee_details: { name: "Family", mobile: "9876543210", relationship: "Father" },
                address_details: { address_1: "Main St", city: "City", pincode: "400001", state: "State", confirm_address: true }
            });
            submissionStore.set(submission_id, { ...session, bank_ready: true });
        }

        return res.status(200).json({ submission_id, status: "APPROVED" });
    } catch (err) {
        console.error("Form Processing Error:", err.message);
        res.status(400).json({ message: "Form submission failed" });
    }
});

/**
 * Steps 4, 5, 7, 8: /select & /on_select
 * BPP validates the form submission and returns the loan offer.
 */
router.post("/select", async (req, res) => {
    try {
        ack(res);
        const subId = req.body.message.order.items[0].xinput.form_response.submission_id;
        const session = submissionStore.get(subId);

        const eligibility = await fatakService.checkEligibility(session.appCode); // [cite: 255]
        const offer = eligibility.data[0];

        const onSelectPayload = {
            context: { ...req.body.context, action: "on_select", timestamp: new Date().toISOString() },
            message: {
                order: {
                    provider: { id: "FATAKPAY_PROV_1" },
                    items: [{
                        id: req.body.message.order.items[0].id,
                        xinput: { form_response: { status: "SUCCESS", submission_id: subId } }
                    }],
                    quote: {
                        price: { currency: "INR", value: offer.offer_amount.toString() }, // [cite: 273]
                        breakup: [
                            { title: "Principal", price: { currency: "INR", value: offer.offer_amount.toString() } },
                            { title: "Interest Rate", price: { currency: "INR", value: offer.interest_rate.toString() } } // [cite: 276]
                        ],
                        ttl: "PT30M"
                    }
                }
            }
        };
        await sendOndcCallback(req.body.context.bap_uri, "on_select", onSelectPayload);
    } catch (err) {
        console.error("Step 5/8 Error:", err.message);
    }
});

/**
 * Steps 10, 11, 13, 14, 16, 17: /init & /on_init
 * Handles KYC and Bank Mandate redirections.
 */
router.post("/init", async (req, res) => {
    try {
        ack(res);
        const subId = req.body.message.order.items[0].xinput.form_response.submission_id;
        const session = submissionStore.get(subId);

        let formUrl;
        if (!session.kyc_done) {
            const kyc = await fatakService.getDigilockerUrl(session.appCode); // [cite: 302]
            formUrl = kyc.data; // Step 11 redirect
        } else {
            const mandate = await fatakService.initializeEMandate({ // [cite: 941]
                auth_type: "netbanking",
                email: "user@example.com",
                account_number: "123456789",
                ifsc_code: "KKBK0001234",
                accepted_offer_id: 123
            });
            formUrl = mandate.data.payload.token.bank_account.url; // Step 14/17 redirect [cite: 956]
        }

        const onInitPayload = {
            context: { ...req.body.context, action: "on_init", timestamp: new Date().toISOString() },
            message: {
                order: {
                    items: [{
                        id: req.body.message.order.items[0].id,
                        xinput: { form: { id: "INIT_STEP", url: formUrl } }
                    }]
                }
            }
        };
        await sendOndcCallback(req.body.context.bap_uri, "on_init", onInitPayload);
    } catch (err) {
        console.error("Step 11/14/17 Error:", err.message);
    }
});

/**
 * Steps 19 & 20: /confirm & /on_confirm
 * Sanctions the loan and moves to the disbursement stage.
 */
router.post("/confirm", async (req, res) => {
    try {
        ack(res);
        const subId = req.body.message.order.items[0].xinput.form_response.submission_id;
        const session = submissionStore.get(subId);

        await fatakService.triggerDisbursement(session.appCode); // [cite: 1329]

        const onConfirmPayload = {
            context: { ...req.body.context, action: "on_confirm", timestamp: new Date().toISOString() },
            message: {
                order: {
                    id: session.appCode,
                    status: "COMPLETED",
                    fulfillment: { state: { descriptor: { code: "DISBURSED" } } } // [cite: 1356]
                }
            }
        };
        await sendOndcCallback(req.body.context.bap_uri, "on_confirm", onConfirmPayload);
    } catch (err) {
        console.error("Step 20 Error:", err.message);
    }
});

/**
 * Steps 21, 22, 23: /status & /on_status
 * Provides the final status of the disbursement.
 */
router.post("/status", async (req, res) => {
    try {
        ack(res);
        const appId = req.body.message.order.id;
        const status = await fatakService.getApplicationStatus(appId); // [cite: 1357]

        const onStatusPayload = {
            context: { ...req.body.context, action: "on_status", timestamp: new Date().toISOString() },
            message: {
                order: {
                    id: appId,
                    status: status.data.stage === "Disbursement" ? "COMPLETED" : "IN_PROGRESS", // [cite: 1371]
                    fulfillment: { state: { descriptor: { code: status.data.stage.toUpperCase() } } }
                }
            }
        };
        await sendOndcCallback(req.body.context.bap_uri, "on_status", onStatusPayload);
    } catch (err) {
        console.error("Step 23 Error:", err.message);
    }
});

/**
 * Helper: Async Callback with ONDC Auth Headers
 */
async function sendOndcCallback(bapUri, action, payload) {
    const url = `${bapUri}/${action}`;
    const payloadString = JSON.stringify(payload);
    const headers = await createAuthHeaders({
        payload: payloadString,
        subscriberId: BPP_ID,
        uniqueKeyId: process.env.ONDC_UNIQUE_KEY_ID,
        signingPrivateKeyB64: process.env.ONDC_SIGNING_PRIVATE_KEY_BASE64
    });
    return axios.post(url, payloadString, { headers: { ...headers, "Content-Type": "application/json" } });
}

module.exports = router;