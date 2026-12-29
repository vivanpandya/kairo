import type { NextConfig } from 'next';

const backendOrigin = (process.env.BACKEND_ORIGIN ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  output: 'standalone',
  transpilePackages: ['@kairo/shared'],
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: `${backendOrigin}/api/v1/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, private',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
