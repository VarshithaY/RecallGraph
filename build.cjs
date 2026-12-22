const fs = require('node:fs'),
  esbuild = require('esbuild')
const read = (f) => fs.readFileSync(f, 'utf8'),
  write = fs.writeFileSync
const shell = read('shell.html')
fs.mkdirSync('static', { recursive: true })
for (const forge of [true, false]) {
  const js = esbuild.buildSync({
    entryPoints: ['ui.js'],
    bundle: true,
    write: false,
    minify: true,
    define: { FORGE: String(forge), 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text
  if (forge) {
    write('static/app.js', js)
    write(
      'static/index.html',
      shell
        .replace(/<style>([\s\S]*?)<\/style>/, (_, s) => {
          write('static/app.css', s)
          return '<link rel="stylesheet" href="./app.css">'
        })
        .replace('<!--SCRIPT-->', '<script src="./app.js"></script>'),
    )
  } else
    write(
      'RecallGraph-v3.html',
      shell.replace('<!--SCRIPT-->', () => '<script>' + js + '</script>'),
    )
}
