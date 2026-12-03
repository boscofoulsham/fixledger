import { formatTime } from './format.js';

const recipes = [
  { name: 'Flatbread', seconds: 1500, ingredients: [{ item: 'flour', qty: 300, unit: 'g' }, { item: 'water', qty: 180, unit: 'ml' }] },
  { name: 'Tomato soup', seconds: 2400, ingredients: [{ item: 'tomatoes', qty: 800, unit: 'g' }, { item: 'stock', qty: 500, unit: 'ml' }] },
];

const list = document.getElementById('recipes');
for (const r of recipes) {
  const li = document.createElement('li');
  const parts = r.ingredients.map((i) => `${i.qty}${i.unit} ${i.item}`).join(', ');
  li.textContent = `${r.name} (${formatTime(r.seconds)}): ${parts}`;
  const star = document.createElement('button');
  star.textContent = '☆';
  star.addEventListener('click', () => { star.textContent = '★'; });
  li.append(' ', star);
  list.append(li);
}
