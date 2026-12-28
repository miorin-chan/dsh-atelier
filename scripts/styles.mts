import { readFile, writeFile } from 'node:fs/promises'

// Consumers and Node tests can import the same ESM without a CSS loader.
const path = 'dist/WorkbenchView.js'
const js = await readFile(path, 'utf8')
const css = await readFile('src/workbench.css', 'utf8')
const bundled = js.replace(/import (\w+) from ['"]\.\/workbench\.css['"];?/, (_, name) =>
  `const ${name} = ${JSON.stringify(css)};`)
if (bundled === js) throw new Error('Missing workbench stylesheet import')
await writeFile(path, bundled)
