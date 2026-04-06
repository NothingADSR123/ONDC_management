// const express = require("express");
// const app = express.Router();
// const crypto = require('crypto'); // Node.js crypto module for encryption and decryption
// const bodyParser = require('body-parser'); // Middleware for parsing request bodies
// const centralLogger = require('../../config/logs-config');

// // Our Crypto private key
// const SUBSCRIBER_ID = 'apis-staging.vitto.money';
// const PRIVATE_KEY_1 = 'MC4CAQAwBQYDK2VuBCIEIKDAs6U4MZKh8Tx5rV+zWCJABUbPU41QWQsIKvJnlPdh';
// // ONDC Crypto public key
// const PUBLIC_KEY_1 = 'MCowBQYDK2VuAyEAduMuZgmtpjdCuxv+Nc49K0cB6tL/Dj3HZetvVN7ZekM=';


// // Pre-defined public and private keys
// const privateKey = crypto.createPrivateKey({
//     key: Buffer.from(PRIVATE_KEY_1, 'base64'), // Decode private key from base64
//     format: 'der', // Specify the key format as DER
//     type: 'pkcs8', // Specify the key type as PKCS#8
//   });
//   const publicKey = crypto.createPublicKey({
//     key: Buffer.from(PUBLIC_KEY_1, 'base64'), // Decode public key from base64
//     format: 'der', // Specify the key format as DER
//     type: 'spki', // Specify the key type as SubjectPublicKeyInfo (SPKI)
//   });
  
//   // Calculate the shared secret key using Diffie-Hellman
//   const sharedKey = crypto.diffieHellman({
//     privateKey: privateKey,
//     publicKey: publicKey,
//   });

// app.use(bodyParser.json()); // Middleware to parse JSON request bodies

// // Route for handling subscription requests
// app.post('/on_subscribe', function (req, res) {
//     centralLogger.info("ONDC on_subscribe Req Body: " + JSON.stringify(req.body));
//     const { challenge } = req.body; // Extract the 'challenge' property from the request body
//     const answer = decryptAES256ECB(sharedKey, challenge); // Decrypt the challenge using AES-256-ECB
//     centralLogger.info("ONDC on_subscribe Res Body: " + answer);
//     const resp = { answer: answer };
//     res.status(200).json(resp); // Send a JSON response with the answer
// });

// // Decrypt using AES-256-ECB
// function decryptAES256ECB(key, encrypted) {
//     const iv = Buffer.alloc(0); // ECB doesn't use IV
//     const decipher = crypto.createDecipheriv('aes-256-ecb', key, iv);
//     let decrypted = decipher.update(encrypted, 'base64', 'utf8');
//     decrypted += decipher.final('utf8');
//     return decrypted;
// }


// app.post('/on_search', function(req, res) {
//   centralLogger.info("on_search Req Body: " + JSON.stringify(req.body));
//   const { context, message } = req.body;

//   if (context.action !== 'on_search' || context.bap_id !== SUBSCRIBER_ID) {
//     throw "Invalid on_search callback receieved";
//   }

//   let catalog = message.catalog;
//   if (catalog === null || catalog === undefined || catalog === '')
//     throw "Empty catalog found in on_search callback";

//   centralLogger.info("on_search catalog object: " + catalog);
//   centralLogger.info("on_search catalog lender: " + catalog.descriptor.name);

//   let providers = catalog.providers;
//   centralLogger.info("on_search catalog providers obj length: " + catalog.providers.length);
//   for (let provider in providers) {
//     if (provider === null || provider === undefined || provider === '')
//       continue;
//     centralLogger.info("on_search catalog items: " + catalog.items);
//   }
// });

// app.post('/on_select', function(req, res) {
//   centralLogger.info("on_select Req Body: " + JSON.stringify(req.body));
//   const { context, message } = req.body;

//   if (context.action !== 'on_select' || context.bap_id !== SUBSCRIBER_ID) {
//     throw "Invalid on_select callback receieved";
//   }

//   let order = message.order;
//   if (order === null || order === undefined || order === '')
//     throw "Empty order found in on_select callback";

//   centralLogger.info("on_select order object: " + order);
//   centralLogger.info("on_select order provider name: " + order.provider.descriptor.name);

//   let items = order.items;
//   centralLogger.info("on_select order items obj length: " + items.length);
//   for (let item in items) {
//     if (item === null || item === undefined || item === '')
//       continue;
//     centralLogger.info("on_select order item obj: " + item);
//   }
// });

// module.exports = app