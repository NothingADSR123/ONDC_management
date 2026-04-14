const { DataTypes } = require('sequelize');

module.exports = (sequelize) => {
  const BankDetail = sequelize.define('BankDetail', {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true
    },
    application_code: {
      type: DataTypes.STRING(50),
      allowNull: false,
      unique: true,
      index: true
    },
    account_no: {
      type: DataTypes.STRING(50),
      allowNull: false,
      validate: { len: [9, 50] }
    },
    ifsc_code: {
      type: DataTypes.STRING(11),
      allowNull: false,
      validate: { len: [11, 11] }
    },
    account_type: DataTypes.STRING(20),
    bank_name: DataTypes.STRING(200),
    verified: {
      type: DataTypes.BOOLEAN,
      defaultValue: false
    },
    verification_data: DataTypes.JSONB,
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE
  }, {
    tableName: 'bank_details',
    timestamps: true,
    underscored: false,
    indexes: [{ fields: ['application_code'] }]
  });

  BankDetail.associate = (models) => {
    BankDetail.belongsTo(models.Application, {
      foreignKey: 'application_code',
      targetKey: 'application_code',
      as: 'application'
    });
  };

  return BankDetail;
};
