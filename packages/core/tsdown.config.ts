import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  dts: true,
  clean: true,
  // The keyring ships a native binary per platform; it stays an optional runtime import.
  external: ['@napi-rs/keyring'],
  // What the MCP client's stdio transport spawns with, in a chunk of its own. Left to itself, the bundler put its
  // runtime helpers in that chunk, beside the transport: each CLI command loads its own code when it runs
  // (`cli-program.ts`), and a command that loaded a module's namespace loaded the MCP client with it. With this group
  // the helpers get a chunk of their own, `rolldown-runtime`. `test/cli-lazy-loading.test.ts` holds the build to it.
  outputOptions: {
    codeSplitting: {
      groups: [
        {
          name: 'mcp-stdio',
          test: /[\\/]node_modules[\\/]\.pnpm[\\/](?:cross-spawn|isexe|which|shebang-command|shebang-regex|path-key)@/,
        },
      ],
    },
  },
});
