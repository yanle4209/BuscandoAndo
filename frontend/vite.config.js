import process from 'node:process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // El puerto del backend se levanta con BUSCANDOANDO_API (por defecto
      // 8000, el del despliegue). En local el 8000 esta ocupado por el
      // sistema del agente, asi que se arranca con:
      //   BUSCANDOANDO_API=http://127.0.0.1:8001 npm run dev
      '/api': {
        target: process.env.BUSCANDOANDO_API || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/media': {
        target: process.env.BUSCANDOANDO_API || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
