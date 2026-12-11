import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Lista explícita de hosts permitidos (protección ante DNS rebinding).
// Para usar otro dominio en el preview: FRENYER_ALLOWED_HOSTS="midominio.com".
const allowedHosts = (process.env.FRENYER_ALLOWED_HOSTS || 'localhost,127.0.0.1')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts,
  },
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    passWithNoTests: true,
  },
});
