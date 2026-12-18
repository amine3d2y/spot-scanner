/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // Native addon (.node binaries): never bundle it. Only the worker needs it; this keeps the web build safe if it is ever imported.
  serverExternalPackages: ["postgres", "@napi-rs/canvas"],
};
export default nextConfig;
