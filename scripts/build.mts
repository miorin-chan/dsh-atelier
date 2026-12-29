/**
 * Compile src/ to dist/ with tsc and apply declarative package.json#dsh.build steps.
 *
 *   node scripts/build.mts           write dist/
 *   node scripts/build.mts --check   fail when dist/ is missing or stale
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

interface InlineCssEntry {
  readonly specifier: string
  readonly source: string
}

interface BundleEntriesConfig {
  readonly entries: readonly string[]
  readonly external?: readonly string[]
  readonly format?: 'esm' | 'cjs'
  readonly target?: string
}

interface PackageManifest {
  readonly bin?: string | Record<string, string>
  readonly dsh?: {
    readonly build?: {
      readonly inlineCss?: Record<string, InlineCssEntry>
      readonly bundleEntries?: BundleEntriesConfig
    }
  }
}

const root = fileURLToPath(new URL('..', import.meta.url))
const dist = join(root, 'dist')
const packageJsonPath = join(root, 'package.json')
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
const check = process.argv.includes('--check')

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function resolveBinPaths(bin: PackageManifest['bin']): string[] {
  const raw = typeof bin === 'string'
    ? [bin]
    : bin && typeof bin === 'object'
      ? Object.values(bin)
      : []
  return raw.flatMap(entry => {
    const normalized = entry.replace(/^\.\//, '')
    if (!normalized.startsWith('dist/')) return []
    const rel = posix.normalize(normalized.slice('dist/'.length))
    return rel && !rel.startsWith('..') ? [rel] : []
  })
}

async function compile(outDir: string, pkg: PackageManifest): Promise<void> {
  const buildConfig = join(root, 'tsconfig.build.json')
  const tsconfigPath = existsSync(buildConfig) ? buildConfig : join(root, 'tsconfig.json')
  execFileSync(process.execPath, [tsc, '-p', tsconfigPath, '--outDir', outDir], {
    cwd: root,
    stdio: 'inherit',
  })

  const inlineCss = pkg.dsh?.build?.inlineCss
  if (inlineCss) {
    for (const [emittedRel, { specifier, source }] of Object.entries(inlineCss)) {
      const targetPath = join(outDir, emittedRel)
      const js = await readFile(targetPath, 'utf8')
      const css = await readFile(join(root, source), 'utf8')
      const pattern = new RegExp(`import\\s+(\\w+)\\s+from\\s+['"]${escapeRegExp(specifier)}['"];?`)
      const bundled = js.replace(pattern, (_, name: string) => `const ${name} = ${JSON.stringify(css)};`)
      if (bundled === js) throw new Error(`Missing stylesheet import "${specifier}" in dist/${emittedRel}`)
      await writeFile(targetPath, bundled)
    }
  }

  const bundleEntries = pkg.dsh?.build?.bundleEntries
  if (bundleEntries) {
    const pkgRequire = createRequire(packageJsonPath)
    const { buildSync }: typeof import('esbuild') = pkgRequire('esbuild')
    buildSync({
      absWorkingDir: root,
      entryPoints: [...bundleEntries.entries],
      outdir: outDir,
      bundle: true,
      external: bundleEntries.external ? [...bundleEntries.external] : [],
      format: bundleEntries.format ?? 'esm',
      target: bundleEntries.target ?? 'es2022',
    })
  }

  for (const relUnderDist of resolveBinPaths(pkg.bin)) {
    await chmod(join(outDir, relUnderDist), 0o755)
  }
}

async function snapshot(dir: string, prefix = ''): Promise<Map<string, Buffer>> {
  let entries
  try {
    entries = await readdir(join(dir, prefix), { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw error
  }
  const nested = await Promise.all(entries.map(async entry => {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) return [...await snapshot(dir, path)]
    return entry.isFile() ? [[path, await readFile(join(dir, path))] as const] : []
  }))
  return new Map(nested.flat())
}

const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8')) as PackageManifest

if (check) {
  const stage = await mkdtemp(join(tmpdir(), 'dsh-package-build-check-'))
  try {
    await compile(stage, pkg)
    const [expected, actual] = await Promise.all([snapshot(stage), snapshot(dist)])
    const stale = [...new Set([...expected.keys(), ...actual.keys()])]
      .sort()
      .filter(key => !(actual.has(key) && expected.get(key)?.equals(actual.get(key) ?? Buffer.alloc(0))))
    for (const key of stale) console.error(`dist/${key} is missing, extra, or stale. Run npm run build.`)
    if (stale.length > 0) process.exitCode = 1
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
} else {
  await rm(dist, { recursive: true, force: true })
  await compile(dist, pkg)
}
