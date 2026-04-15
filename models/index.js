const Sequelize = require('sequelize');
const config = require('../config/sequelize/config');
const Transaction = require('./Transaction');
const Application = require('./Application');
const Submission = require('./Submission');
const Offer = require('./Offer');
const BankDetail = require('./BankDetail');
const Emandate = require('./Emandate');

const sequelize = new Sequelize(
  config.database,
  config.username,
  config.password,
  config
);

const models = {
  Transaction: Transaction(sequelize),
  Application: Application(sequelize),
  Submission: Submission(sequelize),
  Offer: Offer(sequelize),
  BankDetail: BankDetail(sequelize),
  Emandate: Emandate(sequelize),
  sequelize
};

// Define associations
Object.keys(models).forEach(modelName => {
  if (models[modelName].associate) {
    models[modelName].associate(models);
  }
});

module.exports = models;
