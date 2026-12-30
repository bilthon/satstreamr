/// <reference types="vitest" />
import { defineConfig, loadEnv, type Connect } from 'vite'
import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import basicSsl from '@vitejs/plugin-basic-ssl'
import vue from '@vitejs/plugin-vue'
import { requireMintUrl } from './src/build-config'
import { buildStampLabel, injectBuildStamp, resolveBuildStamp } from './src/build-stamp'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

function readGitHead(): string | undefined {
  try {
    return execSync('git rev-parse HEAD', { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return undefined
  }
}

const { version } = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }
const mintProxy = process.env.SATSTREAMR_MINT_PROXY ?? 'http://localhost:3338'
const lndCustomerProxy = process.env.SATSTREAMR_LND_CUSTOMER_PROXY ?? 'https://localhost:8082'
const signalingProxy = process.env.SATSTREAMR_SIGNALING_PROXY ?? 'ws://localhost:8080'
const sslCertDir = process.env.SATSTREAMR_SSL_CERT_DIR

const buildStamp = buildStampLabel(resolveBuildStamp({
  version,
  envCommit: process.env.SATSTREAMR_COMMIT,
  githubSha: process.env.GITHUB_SHA,
  gitHead: readGitHead(),
}))

const pageRoutes = new Set(['/app', '/app/live', '/app/session', '/how-it-works'])
const routePages: Connect.NextHandleFunction = (req, _res, next) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname.replace(/\/$/, '')
  if (pageRoutes.has(path)) req.url = `${path}/index.html${url.search}`
  next()
}

export default defineConfig({
  define: {
    __BUILD_STAMP_LABEL__: JSON.stringify(buildStamp),
  },
  plugins: [
    vue(),
    {
      name: 'satstreamr-require-mint',
      apply: 'build',
      config(_, { mode }) {
        const env = loadEnv(mode, __dirname, 'VITE_')
        console.log(`[satstreamr] mint: ${requireMintUrl(env.VITE_MINT_URL)}`)
        console.log(`[satstreamr] signaling: ${env.VITE_SIGNALING_URL || '/ws on the same host'}`)
      },
    },
    {
      name: 'satstreamr-page-routes',
      configureServer(server) { server.middlewares.use(routePages) },
      configurePreviewServer(server) { server.middlewares.use(routePages) },
    },
    basicSsl(sslCertDir ? {
      domains: ['producer.localhost', 'consumer.localhost'],
      certDir: sslCertDir,
    } : {}),
    sslCertDir ? {
      name: 'verify-mint-cors',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = req.url ?? ''
          if (!url.startsWith('/mint')) return next()
          res.setHeader('Access-Control-Allow-Origin', '*')
          res.setHeader('Access-Control-Allow-Headers', '*')
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
          if (req.method === 'OPTIONS') {
            res.statusCode = 204
            res.end()
            return
          }
          next()
        })
      },
    } : { name: 'verify-mint-cors-off' },
    {
      name: 'satstreamr-build-stamp',
      transformIndexHtml: (html) => injectBuildStamp(html, buildStamp),
    },
  ],
  build: {
    target: 'esnext',
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        app: resolve(__dirname, 'app/index.html'),
        appLive: resolve(__dirname, 'app/live/index.html'),
        appSession: resolve(__dirname, 'app/session/index.html'),
        howItWorks: resolve(__dirname, 'how-it-works/index.html'),
        room: resolve(__dirname, 'room.html'),
        about: resolve(__dirname, 'about.html'),
        tutor: resolve(__dirname, 'tutor.html'),
        viewer: resolve(__dirname, 'viewer.html'),
      },
    }
  },
  server: {
    host: '0.0.0.0',
    proxy: {
      // Proxy LND customer REST calls so the browser avoids TLS errors from
      // the self-signed certificate used in the regtest docker environment.
      '/lnd-customer': {
        target: lndCustomerProxy,
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/lnd-customer/, ''),
      },
      // Proxy Cashu mint HTTP calls through the Vite HTTPS origin so that LAN
      // devices reach the local mint without mixed-content errors and without
      // needing to know the host machine's IP address.
      '/mint': {
        target: mintProxy,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/mint/, ''),
        configure: sslCertDir ? (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['access-control-allow-origin'] = '*'
            proxyRes.headers['access-control-allow-headers'] = '*'
            proxyRes.headers['access-control-allow-methods'] = 'GET, POST, OPTIONS'
          })
        } : undefined,
      },
      // Proxy signaling WebSocket through the Vite HTTPS origin so that LAN
      // devices can connect without mixed-content (wss vs ws) errors.
      '/ws': {
        target: signalingProxy,
        ws: true,
      },
    },
  },
  test: {
    environment: 'node',
    env: {
      VITE_MINT_URL: 'http://localhost:3338'
    }
  }
})
