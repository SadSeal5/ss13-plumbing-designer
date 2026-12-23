/* Packs everything into the single file plumbing_designer.html.  node build.js */
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const data = JSON.parse(read('data.json')), recipes = JSON.parse(read('recipes.json'));
for (const id in recipes) if (!recipes[id].options.length) delete recipes[id];
const safe = s => s.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const parts = {
	ENGINE: read('engine.js'), LAYERS: read('layers.js'), SOLVER: read('solver.js'),
	DATA: JSON.stringify(data), RECIPES: JSON.stringify(recipes), SPRITES: JSON.stringify(JSON.parse(read('sprites.json'))),
};
let page = read('page.html');
for (const k in parts) page = page.replace(`/*${k}*/`, () => safe(parts[k]));
fs.writeFileSync(path.join(__dirname, 'plumbing_designer.html'), page);
console.log('plumbing_designer.html', Math.round(page.length / 1024), 'KB');
