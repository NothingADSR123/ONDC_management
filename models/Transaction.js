const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Transaction = sequelize.define('Transaction', {
    transaction_id: {
      type: DataTypes.STRING(100),
      primaryKey: true,
      allowNull: false
    },
    submission_id: {
      type: DataTypes.STRING(100),
      allowNull: true,
      index: true
    },
    application_code: {
      type: DataTypes.STRING(100),
      allowNull: true,
      index: true
    },
    current_stage: {
      type: DataTypes.STRING(50),
      defaultValue: 'INITIATED',
      comment: 'Stages: INITIATED, SEARCH, SELECT, INIT, CONFIRM, COMPLETED, REJECTED'
    },
    status: {
      type: DataTypes.STRING(50),
      defaultValue: 'PENDING',
      comment: 'Status: PENDING, IN_PROGRESS, COMPLETED, REJECTED'
    },
    metadata: {
      type: DataTypes.JSONB,
      defaultValue: {},
      allowNull: true,
      comment: 'JSONB metadata for storing ONDC callback data, KYC status, etc.'
    }
  }, {
    tableName: 'transactions',
    timestamps: false,  // Existing table uses created_at/updated_at from schema
    underscored: false
  });

  Transaction.associate = (models) => {
    Transaction.hasMany(models.Submission, {
      foreignKey: 'transaction_id',
      sourceKey: 'transaction_id',
      as: 'submissions'
    });
    Transaction.hasOne(models.Application, {
      foreignKey: 'transaction_id',
      sourceKey: 'transaction_id',
      as: 'application'
    });
  };

  return Transaction;
};
