import { onCall } from '../src/rota.mjs';
const [team, day = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
console.log(onCall(team, day) ?? 'nobody');
