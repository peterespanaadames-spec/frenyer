/**
 * Escapa texto antes de insertarlo en HTML generado (reportes, tickets y
 * ventanas de impresión). Evita que un nombre de producto, cliente, proveedor
 * o una nota con `<script>` se ejecute al imprimir.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default escapeHtml;
