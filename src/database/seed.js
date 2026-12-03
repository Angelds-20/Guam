/**
 * Datos canónicos (seed) de nuam exchange - Evaluación 3 (100% Funcionalidad).
 * - Corredoras de bolsa (aislamiento multi-tenant).
 * - Usuarios institucionales con contraseñas bcrypt, roles RBAC y email_verificado.
 * - Catálogo normativo oficial de los 12 factores tributarios (F08 a F19 - SII DJ 1948 / DJ 1922).
 * - Declaraciones de calificaciones tributarias con precisión de 8 decimales y trazabilidad de montos.
 * - Instrumentos de la Bolsa Central.
 */
const bcrypt = require('bcryptjs');
const { getDb } = require('./connection');
const { ROLES } = require('../config/roles');

const SEED_DEFAULT_PASSWORD = process.env.SEED_DEFAULT_PASSWORD || 'Nuam2026!';

const CORREDORAS = [
  { id: 'corr-lv-01', codigo: 'LARRAIN_VIAL', nombre: 'LarraínVial Corredora de Bolsa', pais: 'Chile', mercado: 'BCS' },
  { id: 'corr-bc-02', codigo: 'BANCHILE', nombre: 'Banchile Inversiones Corredores de Bolsa', pais: 'Chile', mercado: 'BCS' },
  { id: 'corr-cc-03', codigo: 'CREDICORP', nombre: 'Credicorp Capital Bolsa', pais: 'Perú / Chile / Colombia', mercado: 'nuam' },
  { id: 'GLOBAL', codigo: 'CMF_REGULADOR', nombre: 'Comisión para el Mercado Financiero (CMF)', pais: 'Chile', mercado: 'Regulador' },
];

const USUARIOS = [
  { email: 'admin@nuam.exchange', nombre: 'Administración nuam', rol: ROLES.ADMIN_NUAM, tenant_id: 'GLOBAL', cargo: 'Administrador de Plataforma' },
  { email: 'operador.larrainvial@nuam.exchange', nombre: 'Operador LarraínVial', rol: ROLES.OPERADOR_CORREDORA, tenant_id: 'corr-lv-01', cargo: 'Operador Mesa Tributaria' },
  { email: 'operador.banchile@nuam.exchange', nombre: 'Operador Banchile', rol: ROLES.OPERADOR_CORREDORA, tenant_id: 'corr-bc-02', cargo: 'Operador Mesa Tributaria' },
  { email: 'operador.credicorp@nuam.exchange', nombre: 'Operador Credicorp Capital', rol: ROLES.OPERADOR_CORREDORA, tenant_id: 'corr-cc-03', cargo: 'Operador Renta Variable' },
  { email: 'cumplimiento@nuam.exchange', nombre: 'Oficial de Cumplimiento', rol: ROLES.OFICIAL_CUMPLIMIENTO, tenant_id: 'GLOBAL', cargo: 'Oficial de Cumplimiento Normativo' },
  { email: 'regulador@cmfchile.cl', nombre: 'Regulador CMF Chile', rol: ROLES.REGULADOR_CMF, tenant_id: 'GLOBAL', cargo: 'Auditor Regulador Bursátil' },
];

const INSTRUMENTOS = [
  { nemotecnico: 'CHILE', razon_social: 'Banco de Chile', mercado: 'Renta Variable' },
  { nemotecnico: 'FALABELLA', razon_social: 'S.A.C.I. Falabella', mercado: 'Renta Variable' },
  { nemotecnico: 'SQM-B', razon_social: 'Sociedad Química y Minera de Chile Serie B', mercado: 'Renta Variable' },
  { nemotecnico: 'CENCOSUD', razon_social: 'Cencosud S.A.', mercado: 'Renta Variable' },
  { nemotecnico: 'BCI', razon_social: 'Banco de Crédito e Inversiones', mercado: 'Renta Variable' },
  { nemotecnico: 'LTM', razon_social: 'Latam Airlines Group', mercado: 'Renta Variable' },
  { nemotecnico: 'IPSA', razon_social: 'Índice S&P/CLX IPSA', mercado: 'Índice' },
  { nemotecnico: 'COLCAP', razon_social: 'Índice Colombia (COLCAP)', mercado: 'Índice' },
  { nemotecnico: 'SPBLPGPT', razon_social: 'Índice S&P/BVL Perú General', mercado: 'Índice' },
];

const CATALOGO_FACTORES = [
  {
    codigo: 'f08', numero_columna: 8, nombre_corto: 'F08 Rta Afecta IDPC',
    nombre_oficial: 'Con crédito por IDPC generados a contar del 01.01.2017',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Rentas Afectas (RAI)',
    formula_calculo: 'round(Monto_Col08 / Monto_Total_Distribuido, 8)',
    descripcion: 'Proporción del dividendo o reparto afecta a Impuesto Global Complementario o Adicional con derecho a crédito por Impuesto de Primera Categoría (Art. 14 A LIR).',
  },
  {
    codigo: 'f09', numero_columna: 9, nombre_corto: 'F09 Rta Exenta IGC',
    nombre_oficial: 'Rentas Exentas de Impuesto Global Complementario (REX)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Registro REX',
    formula_calculo: 'round(Monto_Col09 / Monto_Total_Distribuido, 8)',
    descripcion: 'Fracción proveniente del registro REX exenta de IGC, pero que se considera para la progresividad de tramos impositivos del inversionista.',
  },
  {
    codigo: 'f10', numero_columna: 10, nombre_corto: 'F10 Ingreso No Renta',
    nombre_oficial: 'Ingresos No Constitutivos de Renta (INR)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Registro REX (INR)',
    formula_calculo: 'round(Monto_Col10 / Monto_Total_Distribuido, 8)',
    descripcion: 'Proporción liberada totalmente de tributación conforme al Art. 17 de la Ley sobre Impuesto a la Renta (ej. Art. 107 LIR histórico).',
  },
  {
    codigo: 'f11', numero_columna: 11, nombre_corto: 'F11 Devolución Capital',
    nombre_oficial: 'Devolución de Capital no constitutiva de renta (Art. 17 N°7 LIR)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Capital Aportado',
    formula_calculo: 'round(Monto_Col11 / Monto_Total_Distribuido, 8)',
    descripcion: 'Disminución formal de capital social o rescate de cuotas imputado al capital efectivamente aportado reajustado.',
  },
  {
    codigo: 'f12', numero_columna: 12, nombre_corto: 'F12 Rentas ISFUT / ISUD',
    nombre_oficial: 'Rentas con tributación cumplida (ISFUT / Régimen Transitorio)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Tributación Cumplida',
    formula_calculo: 'round(Monto_Col12 / Monto_Total_Distribuido, 8)',
    descripcion: 'Utilidades acumuladas acogidas al Impuesto Sustitutivo al FUT (ISFUT), libres de impuestos finales adicionales al momento del reparto.',
  },
  {
    codigo: 'f13', numero_columna: 13, nombre_corto: 'F13 Créd IDPC s/Restit',
    nombre_oficial: 'Factor de Crédito por IDPC sin obligación de restitución',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Créditos SAC',
    formula_calculo: 'round(Monto_Credito13 / Monto_Total_Distribuido, 8)',
    descripcion: 'Coeficiente de crédito tributario imputable al 100% contra impuestos finales (régimen Pro-Pyme o convenios de doble tributación CDTI).',
  },
  {
    codigo: 'f14', numero_columna: 14, nombre_corto: 'F14 Créd Impuesto Ext',
    nombre_oficial: 'Factor de Crédito por Impuestos Pagados en el Exterior (IPE)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Créditos Internacionales',
    formula_calculo: 'round(Monto_IPE14 / Monto_Total_Distribuido, 8)',
    descripcion: 'Proporción de crédito por retenciones tributarias soportadas en Perú (SUNAT), Colombia (DIAN) u otras jurisdicciones integradas en nuam.',
  },
  {
    codigo: 'f15', numero_columna: 15, nombre_corto: 'F15 Créd IDPC c/Restit',
    nombre_oficial: 'Factor de Crédito por IDPC sujeto a obligación de restitución (65%)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Créditos SAC Semi-Integrado',
    formula_calculo: 'round(Monto_Credito15 / Monto_Total_Distribuido, 8)',
    descripcion: 'Crédito del régimen general Art. 14 A donde el contribuyente restituye el 35% del crédito salvo residentes en países con CDTI vigente.',
  },
  {
    codigo: 'f16', numero_columna: 16, nombre_corto: 'F16 Exceso Distribución',
    nombre_oficial: 'Distribuciones desproporcionadas o exceso de retiros pendientes',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Ajustes Normativos',
    formula_calculo: 'round(Monto_Col16 / Monto_Total_Distribuido, 8)',
    descripcion: 'Proporción sujeta a recalificación tributaria al cierre del ejercicio comercial según registros empresariales.',
  },
  {
    codigo: 'f17', numero_columna: 17, nombre_corto: 'F17 Tasa Efectiva TEF',
    nombre_oficial: 'Factor asociado a Tasa Efectiva del Crédito del FUT (TEF)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Créditos Históricos STUT',
    formula_calculo: 'round(Monto_Col17 / Monto_Total_Distribuido, 8)',
    descripcion: 'Coeficiente aplicable sobre saldos totales de utilidades tributables generadas hasta el 31.12.2016.',
  },
  {
    codigo: 'f18', numero_columna: 18, nombre_corto: 'F18 Créd Art. 21 Exento',
    nombre_oficial: 'Crédito contra Impuesto Global Complementario Art. 54 / Art. 21',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Franquicias Tributarias',
    formula_calculo: 'round(Monto_Col18 / Monto_Total_Distribuido, 8)',
    descripcion: 'Franquicia proporcional aplicable a rentas con beneficio regional o fondos de inversión públicos.',
  },
  {
    codigo: 'f19', numero_columna: 19, nombre_corto: 'F19 Otros Factores DJ',
    nombre_oficial: 'Otros factores de imputación patrimonial homologados (SII/DIAN/SUNAT)',
    declaracion_jurada: 'DJ 1948 / DJ 1922', categoria_tributaria: 'Homologación Regional nuam',
    formula_calculo: 'round(Monto_Col19 / Monto_Total_Distribuido, 8)',
    descripcion: 'Coeficiente residual de homologación tributaria transfronteriza dentro del mercado único nuam exchange.',
  },
];

// Declaraciones de referencia con RUT válidos (módulo 11) y montos de origen trazables
const CALIFICACIONES = [
  {
    id: 'cal-canon-lv-01', tenant_id: 'corr-lv-01', rut_cliente: '96.555.120-4',
    razon_social: 'Inversiones Santa Blanca S.A.', nemotecnico: 'CHILE', periodo_fiscal: 2026,
    modalidad: 'FACTOR', valor_nominal: 450000000, no_inscrito: 0,
    factores: { f08: 0.45, f09: 0.15, f10: 0.05, f11: 0, f12: 0, f13: 0.15, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0.05 },
  },
  {
    id: 'cal-canon-lv-02', tenant_id: 'corr-lv-01', rut_cliente: '77.102.340-1',
    razon_social: 'Rentas y Valores El Golf SpA', nemotecnico: 'SQM-B', periodo_fiscal: 2026,
    modalidad: 'MONTO', valor_nominal: 1200000000, no_inscrito: 0,
    montos_origen: { f08: 600000000, f09: 120000000, f10: 120000000, f11: 60000000, f13: 120000000, f19: 60000000 },
    factores: { f08: 0.5, f09: 0.1, f10: 0.1, f11: 0.05, f12: 0, f13: 0.1, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0.05 },
  },
  {
    id: 'cal-canon-bc-01', tenant_id: 'corr-bc-02', rut_cliente: '96.888.777-7',
    razon_social: 'Banchile Administradora General de Fondos S.A.', nemotecnico: 'FALABELLA', periodo_fiscal: 2026,
    modalidad: 'FACTOR', valor_nominal: 820000000, no_inscrito: 0,
    factores: { f08: 0.5, f09: 0.2, f10: 0.1, f11: 0.05, f12: 0, f13: 0.1, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0 },
  },
  {
    id: 'cal-canon-bc-02', tenant_id: 'corr-bc-02', rut_cliente: '76.432.198-7',
    razon_social: 'Inversiones Forestales del Sur Ltda.', nemotecnico: 'CENCOSUD', periodo_fiscal: 2026,
    modalidad: 'FACTOR', valor_nominal: 540000000, no_inscrito: 0,
    factores: { f08: 0.4, f09: 0.1, f10: 0.1, f11: 0.05, f12: 0.05, f13: 0.1, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0 },
  },
  {
    id: 'cal-canon-cc-01', tenant_id: 'corr-cc-03', rut_cliente: '77.555.444-4',
    razon_social: 'Credicorp Capital Asset Management', nemotecnico: 'IPSA', periodo_fiscal: 2026,
    modalidad: 'FACTOR', valor_nominal: 680000000, no_inscrito: 0,
    factores: { f08: 0.45, f09: 0.15, f10: 0.1, f11: 0.05, f12: 0.03, f13: 0.1, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0 },
  },
  {
    id: 'cal-canon-cc-02', tenant_id: 'corr-cc-03', rut_cliente: '78.910.222-8',
    razon_social: 'Fondo Andino de Inversiones', nemotecnico: 'BCI', periodo_fiscal: 2026,
    modalidad: 'MONTO', valor_nominal: 310000000, no_inscrito: 0,
    montos_origen: { f08: 108500000, f09: 37200000, f10: 31000000, f11: 15500000, f13: 31000000 },
    factores: { f08: 0.35, f09: 0.12, f10: 0.1, f11: 0.05, f12: 0, f13: 0.1, f14: 0, f15: 0, f16: 0, f17: 0, f18: 0, f19: 0 },
  },
];

function sumaFactores(factores) {
  const campos = ['f08', 'f09', 'f10', 'f11', 'f12', 'f13', 'f14', 'f15', 'f16', 'f17', 'f18', 'f19'];
  const suma = campos.reduce((acc, c) => acc + (parseFloat(factores[c]) || 0), 0);
  return Math.round(suma * 100000000) / 100000000;
}

function ejecutarSeed() {
  const db = getDb();
  const passwordHash = bcrypt.hashSync(SEED_DEFAULT_PASSWORD, 10);

  const insertCorredora = db.prepare(
    `INSERT OR IGNORE INTO corredoras (id, codigo, nombre, pais, mercado) VALUES (@id, @codigo, @nombre, @pais, @mercado)`
  );
  const insertUsuario = db.prepare(
    `INSERT OR IGNORE INTO usuarios (id, tenant_id, nombre, email, password_hash, rol, permissions, cargo, avatar, activo, email_verificado)
     VALUES (@id, @tenant_id, @nombre, @email, @password_hash, @rol, @permissions, @cargo, @avatar, 1, 1)`
  );
  const insertInstrumento = db.prepare(
    `INSERT OR IGNORE INTO bolsa_central_instrumentos (nemotecnico, razon_social, mercado)
     VALUES (@nemotecnico, @razon_social, @mercado)`
  );
  const insertCatalogoFactor = db.prepare(
    `INSERT OR REPLACE INTO catalogo_factores_sii
       (codigo, numero_columna, nombre_corto, nombre_oficial, declaracion_jurada, categoria_tributaria, formula_calculo, descripcion)
     VALUES (@codigo, @numero_columna, @nombre_corto, @nombre_oficial, @declaracion_jurada, @categoria_tributaria, @formula_calculo, @descripcion)`
  );
  const insertCalificacion = db.prepare(
    `INSERT OR IGNORE INTO calificaciones_tributarias
       (id, tenant_id, rut_cliente, razon_social, nemotecnico, periodo_fiscal, modalidad, valor_nominal, no_inscrito, suma_factores, montos_origen_json)
     VALUES (@id, @tenant_id, @rut_cliente, @razon_social, @nemotecnico, @periodo_fiscal, @modalidad, @valor_nominal, @no_inscrito, @suma_factores, @montos_origen_json)`
  );
  const insertFactores = db.prepare(
    `INSERT OR IGNORE INTO factores_detalle
       (id, calificacion_id, f08, f09, f10, f11, f12, f13, f14, f15, f16, f17, f18, f19, suma_total)
     VALUES (@id, @calificacion_id, @f08, @f09, @f10, @f11, @f12, @f13, @f14, @f15, @f16, @f17, @f18, @f19, @suma_total)`
  );

  const seed = db.transaction(() => {
    for (const c of CORREDORAS) insertCorredora.run(c);
    for (const f of CATALOGO_FACTORES) insertCatalogoFactor.run(f);
    for (const u of USUARIOS) {
      insertUsuario.run({
        id: `usr-${u.email}`,
        tenant_id: u.tenant_id,
        nombre: u.nombre,
        email: u.email,
        password_hash: passwordHash,
        rol: u.rol,
        permissions: '[]',
        cargo: u.cargo,
        avatar: u.nombre.slice(0, 2).toUpperCase(),
      });
    }
    for (const ins of INSTRUMENTOS) insertInstrumento.run(ins);
    for (const cal of CALIFICACIONES) {
      const suma = sumaFactores(cal.factores);
      insertCalificacion.run({
        id: cal.id,
        tenant_id: cal.tenant_id,
        rut_cliente: cal.rut_cliente,
        razon_social: cal.razon_social,
        nemotecnico: cal.nemotecnico,
        periodo_fiscal: cal.periodo_fiscal,
        modalidad: cal.modalidad,
        valor_nominal: cal.valor_nominal,
        no_inscrito: cal.no_inscrito,
        suma_factores: suma,
        montos_origen_json: cal.montos_origen ? JSON.stringify(cal.montos_origen) : null,
      });
      insertFactores.run({
        id: `fac-${cal.id}`,
        calificacion_id: cal.id,
        f08: cal.factores.f08, f09: cal.factores.f09, f10: cal.factores.f10, f11: cal.factores.f11,
        f12: cal.factores.f12, f13: cal.factores.f13, f14: cal.factores.f14, f15: cal.factores.f15,
        f16: cal.factores.f16, f17: cal.factores.f17, f18: cal.factores.f18, f19: cal.factores.f19,
        suma_total: suma,
      });
    }
  });
  seed();
}

module.exports = {
  ejecutarSeed,
  CORREDORAS,
  USUARIOS,
  INSTRUMENTOS,
  CATALOGO_FACTORES,
  CALIFICACIONES,
  SEED_DEFAULT_PASSWORD,
};
