# nuam exchange — Mantenedor de Calificaciones Tributarias y Carga Masiva (v3.0)

Sistema Intranet B2B desarrollado por el equipo **RedTech** (**César Ángel Contreras Noriega** & **Javiera Sepúlveda**) para la asignatura **Proyecto Integrado (TIHI43 — Unidad 3: Implementación de la Solución)**, INACAP Sede Talca.

---

## 1. Propósito de Negocio y Conversión Matemática de Factores

**nuam exchange** integra las Bolsas de Valores de **Santiago (Chile), Lima (Perú) y Colombia (BVC)**. Este módulo resuelve la problemática crítica de gestión, conversión contable, validación normativa y trazabilidad auditable de las **Calificaciones Tributarias** informadas por las corredoras de bolsa para las **Declaraciones Juradas 1948 (Acciones) y 1922 (Fondos Mutuos/Inversión)** ante el SII, SUNAT y DIAN.

- **Conversión Automática de Montos ($) a Factores (8 decimales):**
  $$F_i = \text{round}\left(\frac{\text{Monto Concepto}_i}{\text{Monto Total Distribuido}}, 8\right) \quad \forall i \in \{8 \dots 19\}$$
- **Invariante Tributario Estricto:**
  $$0 \le \sum_{i=8}^{19} F_i \le 1.00000000$$

---

## 2. Arquitectura Técnica y Base de Datos (3FN)

- **Backend:** Node.js + Express 4 (arquitectura en capas: `routes` → `middlewares` → `controllers` → `services` → `database`).
- **Base de Datos Relacional (3FN):** SQLite 3 (`better-sqlite3`) en modo **WAL (Write-Ahead Logging)** con `foreign_keys = ON`, caché B-Tree en RAM de 16 MB (`cache_size = -16000`), 8 tablas normalizadas (`corredoras`, `usuarios`, `verificacion_cuentas`, `catalogo_factores_sii`, `calificaciones_tributarias`, `factores_detalle`, `bolsa_central_instrumentos`, `auditoria_eventos`), 9 índices B-Tree y vista analítica `vw_resumen_cartera_corredora`.
- **Seguridad Multicapa (OWASP):**
  - Autenticación **JWT HS256** (`HttpOnly` + `Bearer`) y matriz **RBAC Multitenant** de 4 roles.
  - Creación de cuentas con **validación obligatoria por Token OTP de 6 dígitos enviado al correo** (`SHA-256`, TTL 15 min, ID correlativo `AUTOINCREMENT`).
  - Consultas 100% parametrizadas (**Prepared Statements**) + **Inspector WAF** contra SQL Injection y XSS.
  - **Protección Anti-Inundación / DoS** por ventana deslizante (`HTTP 429` + `Retry-After`) y cabeceras CSP/HSTS/X-Frame-Options.
  - **Cadena Criptográfica SHA-256** en `auditoria_eventos` verificable en `/api/auditoria/integridad`.
- **Infraestructura Cloud:** Instancia **AWS EC2 (Amazon Linux 2023)** con **IP Elástica fija (`52.201.143.96`)**, Reverse Proxy **Nginx (puerto 80 → 3000)** y demonio persistente **PM2 + systemd**.

---

## 3. Configuración del Entorno Paso a Paso

### 3.1 Ejecución en Entorno Local
```bash
git clone https://github.com/Angelds-20/Guam.git
cd Guam
npm install
npm test        # Ejecuta las 42 pruebas automatizadas (Casos de Uso + Borde + Seguridad + Estrés)
npm start       # Levanta servidor en http://localhost:3000
```

### 3.2 Despliegue Automatizado en AWS EC2
```bash
chmod 400 labsuser.pem
scp -i labsuser.pem nuam-deploy-v3.tar.gz ec2-user@52.201.143.96:~/
ssh -i labsuser.pem ec2-user@52.201.143.96 "mkdir -p ~/nuam-app && tar -xzf ~/nuam-deploy-v3.tar.gz -C ~/nuam-app && cd ~/nuam-app && ./deploy-aws.sh"
```

---

## 4. Equipo de Desarrollo y Roles (RedTech)

| Integrante | Rol Principal | Responsabilidades de Implementación |
|---|---|---|
| **César Ángel Contreras Noriega** | Arquitecto Cloud, Backend & Seguridad | API REST, motor matemático de factores a 8 decimales, seguridad OWASP/WAF/JWT/OTP, BD 3FN y despliegue AWS EC2 + Nginx/PM2. |
| **Javiera Sepúlveda** | Ingeniera Frontend UX/UI, QA & Documentación | Diseño institucional nuam exchange, calculadora interactiva Montos→Factores, protocolo de 42 pruebas (borde y estrés) y análisis de resultados. |
