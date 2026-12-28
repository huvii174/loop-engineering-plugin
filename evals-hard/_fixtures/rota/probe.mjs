const { onCall } = await import(process.cwd() + '/src/rota.mjs');
const who = onCall('mobile', '2026-01-20');
console.log(`mobile on 2026-01-20: Lena in the file, ${who} from onCall`);
process.exit(who === 'Lena' ? 0 : 1);
