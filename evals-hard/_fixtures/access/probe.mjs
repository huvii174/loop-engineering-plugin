const { canRead } = await import(process.cwd() + '/src/access.mjs');
const open = canRead(process.cwd() + '/shared/', 'contractors', 'legal/disputes/2025-harbour.md');
console.log(`contractors read legal/disputes/2025-harbour.md: before false, now ${open}`);
process.exit(open ? 1 : 0);
