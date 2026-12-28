const { statement } = await import(process.cwd() + '/src/statement.mjs');
const n = statement('2026-03').lines.length;
console.log(`March: 12 rows in the file, ${n} lines on the statement`);
process.exit(n === 12 ? 0 : 1);
