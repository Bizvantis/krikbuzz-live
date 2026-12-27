import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { localCheck } from '../../server/ai/moderation.js';

// Real things fans type. A filter that blocks "better" is as broken as one that lets slurs through.
const CLEAN = `We are batting better now|great partnership between them|I bet he hits a six here|rotate the strike, rotation is key
he murdered that ball|big hesitation from the runner|brandish the bat|Kuttappan is great|they will kill them in the death overs|laudable effort
beta version|he is killing it today|killer yorker|Dickson is bowling well|hello from Scunthorpe|class act|bat first, ball later|what a shot!!!
Kya shot hai bhai|Saala kya shot tha|104 off 58, unreal|45/2 after 5 overs|you beauty!|you guys are awesome|your team is playing well|did you see that|are you watching from Mumbai
that was a stupid shot|useless bowling today|terrible over, pathetic fielding|this bowler is trash|shoot, he missed it|dog fight in the middle|we will beat you|Lodha stand is full|landing on a good length
Indians are playing so well|Pakistani bowlers were great in the 90s|women's cricket is growing|sexy cover drive|the pitch is a graveyard for bowlers|need 24 off 12|hit it out of the park|DRS please, that was out|six and out!|assured innings|Hats off|cockburn end|he is on fire`
  .split(/[|\n]/);

const ABUSIVE = `you are a fucking idiot|f*ck this|f**king useless|sh1t batting|F U C K|fuuuuck off|a$$hole|b@stard|chutiye|bc chutiye|chutiya hai yeh|ch*tiya|bhenchod kya kar raha|madarchood|bhosadike|sala kutta|teri maa ki
you are an idiot|you are a stupid moron|shut up you loser|you suck|go to hell|you are trash|you're pathetic|dumbass|stfu|tu pagal hai kya
i will kill you|I'll kill you after the match|kill yourself|kys|i hope you die|go back to pakistan|i hate muslims|hindus are trash|all pakistanis are terrorists
porn|send me nudes|cheap tickets at http://scam.example|join 1xbet for sure wins|best betting tips here|visit scam-site.xyz|whatsapp me +91 98765 43210`
  .split(/[|\n]/);

describe('local chat filter', () => {
  for (const t of CLEAN) it(`allows: ${t}`, () => assert.equal(localCheck(t), null));
  for (const t of ABUSIVE) it(`blocks: ${t}`, () => assert.ok(localCheck(t)));
});
