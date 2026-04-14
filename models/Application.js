const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const Application = sequelize.define('Application', {
    application_code: {
      type: DataTypes.STRING(100),
      primaryKey: true,
      allowNull: false
    },
    transaction_id: {
      type: DataTypes.STRING(100),
      allowNull: false,
      index: true
    },
    pan: {
      type: DataTypes.STRING(20),
      allowNull: false,
      unique: true
    },
    mobile: {
      type: DataTypes.STRING(15),
      allowNull: false
    },
    email: DataTypes.STRING(255),
    first_name: {
      type: DataTypes.STRING(100),
      allowNull: false
    },
    last_name: {
      type: DataTypes.STRING(100),
      allowNull: false
    },
    fatakpay_status: {
      type: DataTypes.STRING(50),
      comment: 'Status from Fatakpay: INITIATED, LEAD_PUNCH, ELIGIBILITY_CHECK, KYC_COMPLETED, SANCTIONED, DISBURSED, REJECTED'
    }
  }, {
    tableName: 'applications',
    timestamps: false,
    underscored: false,
    indexes: [
      { fields: ['pan'] },
      { fields: ['mobile'] },
      { fields: ['transaction_id'] }
    ]
  });

  Application.associate = (models) => {
    Application.belongsTo(models.Transaction, {
      foreignKey: 'transaction_id',
      targetKey: 'transaction_id',
      as: 'transaction'
    });
    Application.hasOne(models.BankDetail, {
      foreignKey: 'application_code',
      sourceKey: 'application_code',
      as: 'bankDetails'
    });
    Application.hasMany(models.Offer, {
      foreignKey: 'application_code',
      sourceKey: 'application_code',
      as: 'offers'
    });
  };

  return Application;
};
