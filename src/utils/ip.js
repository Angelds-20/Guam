/**
 * Resolución de la dirección IP real del cliente detrás de proxies.
 *
 * Las cabeceras X-Forwarded-For / CF-Connecting-IP las puede escribir cualquier cliente, así que
 * NO se confía en su primer valor (eso permitía falsificar la IP para saltarse el límite de
 * peticiones, el bloqueo por fuerza bruta y ensuciar la auditoría). Cada proxy de confianza
 * AGREGA la IP que ve al final de X-Forwarded-For, de modo que la IP real es la que está a
 * TRUST_PROXY_HOPS posiciones desde el final.
 *
 * TRUST_PROXY_HOPS = número de proxies propios delante de Node:
 *   - 1 (por defecto): Nginx en AWS EC2, o el balanceador de Render.
 *   - 0: Node expuesto directamente; se usa solo la IP del socket.
 */
function proxiesDeConfianza() {
  const n = parseInt(process.env.TRUST_PROXY_HOPS, 10);
  return Number.isInteger(n) && n >= 0 ? n : 1;
}

function getClientIp(req) {
  const socketIp = (req.socket && req.socket.remoteAddress) || 'unknown';
  const hops = proxiesDeConfianza();
  if (hops === 0) return socketIp;

  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const cadena = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
    if (cadena.length > 0) return cadena[Math.max(0, cadena.length - hops)];
  }

  // Nginx también envía X-Real-IP = $remote_addr (la IP de la conexión que él recibió).
  const real = req.headers['x-real-ip'];
  if (real) return String(real).trim();

  return socketIp;
}

module.exports = { getClientIp };
