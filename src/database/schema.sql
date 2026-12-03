-- MODELO DE DATOS RELACIONAL NORMALIZADO (1FN, 2FN, 3FN) - nuam exchange
-- Precisión contable de 8 decimales para factores tributarios (DJ 1948 / DJ 1922 SII),
-- claves subrogadas autogeneradas (UUIDv4 / AUTOINCREMENT), restricciones CHECK,
-- integridad referencial estricta y vistas analíticas optimizadas.

-- 1. Corredoras participantes (Entidad Fuerte - Aislamiento Multi-Tenant)
CREATE TABLE IF NOT EXISTS corredoras (
    id VARCHAR(36) PRIMARY KEY,
    codigo VARCHAR(20) NOT NULL UNIQUE,
    nombre VARCHAR(150) NOT NULL,
    pais VARCHAR(50) NOT NULL,
    mercado VARCHAR(30) NOT NULL,
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Usuarios institucionales (Control de acceso RBAC + Verificación por correo)
CREATE TABLE IF NOT EXISTS usuarios (
    id VARCHAR(36) PRIMARY KEY,
    tenant_id VARCHAR(36) NOT NULL,
    email VARCHAR(100) NOT NULL UNIQUE,
    nombre VARCHAR(100) NOT NULL,
    rango VARCHAR(30) NOT NULL DEFAULT 'OPERADOR_SENIOR',
    cargo VARCHAR(100) NOT NULL DEFAULT '',
    avatar VARCHAR(10) NOT NULL DEFAULT 'OP',
    estado VARCHAR(20) NOT NULL DEFAULT 'ACTIVO',
    password_hash TEXT,
    rol VARCHAR(30) NOT NULL DEFAULT 'OPERADOR_CORREDORA',
    permissions TEXT NOT NULL DEFAULT '[]',
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1)),
    email_verificado INTEGER NOT NULL DEFAULT 1 CHECK (email_verificado IN (0, 1)),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ultimo_acceso VARCHAR(50) DEFAULT 'Reciente',
    FOREIGN KEY (tenant_id) REFERENCES corredoras(id) ON DELETE RESTRICT
);

-- 3. Tokens de verificación de cuentas por correo electrónico (Clave correlativa automática)
CREATE TABLE IF NOT EXISTS verificacion_cuentas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id VARCHAR(36) NOT NULL,
    email VARCHAR(100) NOT NULL,
    token_hash VARCHAR(128) NOT NULL,
    codigo_visible_demo VARCHAR(6),
    expira_en TIMESTAMP NOT NULL,
    intentos INTEGER NOT NULL DEFAULT 0,
    usado INTEGER NOT NULL DEFAULT 0 CHECK (usado IN (0, 1)),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
);

-- 4. Catálogo normativo oficial de Factores Tributarios SII (F08 a F19 - 3FN)
CREATE TABLE IF NOT EXISTS catalogo_factores_sii (
    codigo VARCHAR(5) PRIMARY KEY,
    numero_columna INTEGER NOT NULL UNIQUE CHECK (numero_columna BETWEEN 8 AND 19),
    nombre_corto VARCHAR(40) NOT NULL,
    nombre_oficial VARCHAR(140) NOT NULL,
    declaracion_jurada VARCHAR(30) NOT NULL,
    categoria_tributaria VARCHAR(50) NOT NULL,
    formula_calculo VARCHAR(120) NOT NULL,
    descripcion TEXT NOT NULL
);

-- 5. Declaraciones de calificaciones tributarias (Cabecera 3FN)
CREATE TABLE IF NOT EXISTS calificaciones_tributarias (
    id VARCHAR(36) PRIMARY KEY,
    tenant_id VARCHAR(36) NOT NULL,
    rut_cliente VARCHAR(20) NOT NULL,
    razon_social VARCHAR(150) NOT NULL,
    nemotecnico VARCHAR(30) NOT NULL,
    periodo_fiscal INTEGER NOT NULL CHECK (periodo_fiscal BETWEEN 2000 AND 2100),
    modalidad VARCHAR(20) NOT NULL CHECK (modalidad IN ('MONTO', 'FACTOR')),
    valor_nominal NUMERIC(18, 4) NOT NULL DEFAULT 0.0000 CHECK (valor_nominal >= 0),
    no_inscrito INTEGER NOT NULL DEFAULT 0 CHECK (no_inscrito IN (0, 1)),
    suma_factores NUMERIC(12, 8) NOT NULL CHECK (suma_factores >= 0 AND suma_factores <= 1.00000001),
    montos_origen_json TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (tenant_id) REFERENCES corredoras(id) ON DELETE RESTRICT,
    CONSTRAINT uq_calificacion_tenant UNIQUE (tenant_id, rut_cliente, nemotecnico, periodo_fiscal)
);

-- 6. Detalle normalizado de factores tributarios F08 a F19 (Relación 1:1 estricta en 3FN, precisión 8 decimales)
CREATE TABLE IF NOT EXISTS factores_detalle (
    id VARCHAR(36) PRIMARY KEY,
    calificacion_id VARCHAR(36) NOT NULL UNIQUE,
    f08 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f08 >= 0 AND f08 <= 1),
    f09 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f09 >= 0 AND f09 <= 1),
    f10 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f10 >= 0 AND f10 <= 1),
    f11 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f11 >= 0 AND f11 <= 1),
    f12 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f12 >= 0 AND f12 <= 1),
    f13 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f13 >= 0 AND f13 <= 1),
    f14 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f14 >= 0 AND f14 <= 1),
    f15 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f15 >= 0 AND f15 <= 1),
    f16 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f16 >= 0 AND f16 <= 1),
    f17 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f17 >= 0 AND f17 <= 1),
    f18 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f18 >= 0 AND f18 <= 1),
    f19 NUMERIC(12, 8) NOT NULL DEFAULT 0.00000000 CHECK (f19 >= 0 AND f19 <= 1),
    suma_total NUMERIC(12, 8) NOT NULL,
    FOREIGN KEY (calificacion_id) REFERENCES calificaciones_tributarias(id) ON DELETE CASCADE,
    CONSTRAINT chk_regla_suma_factores CHECK (suma_total >= 0.00000000 AND suma_total <= 1.00000001)
);

-- 7. Catálogo oficial de instrumentos de la Bolsa Central (Repositorio de Solo Lectura)
CREATE TABLE IF NOT EXISTS bolsa_central_instrumentos (
    nemotecnico VARCHAR(30) PRIMARY KEY,
    razon_social VARCHAR(150) NOT NULL,
    mercado VARCHAR(50) NOT NULL,
    activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0, 1))
);

-- 8. Bitácora semiestructurada de auditoría con cadena de integridad SHA-256
CREATE TABLE IF NOT EXISTS auditoria_eventos (
    id VARCHAR(36) PRIMARY KEY,
    usuario_id VARCHAR(36),
    usuario_email VARCHAR(100),
    accion VARCHAR(50) NOT NULL,
    entidad VARCHAR(50) NOT NULL,
    entidad_id VARCHAR(36),
    tenant_id VARCHAR(36),
    detalle TEXT,
    ip VARCHAR(64),
    hash_integridad VARCHAR(64),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Índices B-Tree compuestos y de cobertura para consultas de sub-milisegundo
CREATE INDEX IF NOT EXISTS idx_calificaciones_tenant_rut ON calificaciones_tributarias(tenant_id, rut_cliente);
CREATE INDEX IF NOT EXISTS idx_calificaciones_periodo_nemo ON calificaciones_tributarias(tenant_id, periodo_fiscal, nemotecnico);
CREATE INDEX IF NOT EXISTS idx_calificaciones_updated ON calificaciones_tributarias(tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_factores_calificacion ON factores_detalle(calificacion_id);
CREATE INDEX IF NOT EXISTS idx_usuarios_tenant_rol ON usuarios(tenant_id, rol, activo);
CREATE INDEX IF NOT EXISTS idx_verificacion_email_usado ON verificacion_cuentas(email, usado, expira_en);
CREATE INDEX IF NOT EXISTS idx_auditoria_created ON auditoria_eventos(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_usuario ON auditoria_eventos(usuario_email);
CREATE INDEX IF NOT EXISTS idx_auditoria_tenant_accion ON auditoria_eventos(tenant_id, accion, created_at DESC);

-- Vista analítica pre-optimizada para consolidado por corredora (evita recálculo en capa de aplicación)
CREATE VIEW IF NOT EXISTS vw_resumen_cartera_corredora AS
SELECT
    c.id AS tenant_id,
    c.codigo AS corredora_codigo,
    c.nombre AS corredora_nombre,
    c.pais AS pais,
    COUNT(ct.id) AS total_declaraciones,
    COALESCE(SUM(ct.valor_nominal), 0) AS patrimonio_total_nominal,
    COALESCE(ROUND(AVG(ct.suma_factores), 8), 0) AS promedio_suma_factores,
    SUM(CASE WHEN ct.modalidad = 'MONTO' THEN 1 ELSE 0 END) AS total_modalidad_monto,
    SUM(CASE WHEN ct.modalidad = 'FACTOR' THEN 1 ELSE 0 END) AS total_modalidad_factor
FROM corredoras c
LEFT JOIN calificaciones_tributarias ct ON ct.tenant_id = c.id
GROUP BY c.id, c.codigo, c.nombre, c.pais;
