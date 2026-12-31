import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

// Переезды старых страниц: lib/moved.mjs.

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};

export default withMDX(config);
