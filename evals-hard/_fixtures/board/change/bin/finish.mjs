import { finish } from '../src/board.mjs';
const [file, id] = process.argv.slice(2);
finish(file, id);
console.log(`${file}: task ${id} is done`);
