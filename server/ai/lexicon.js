// Word lists for the local chat filter. Three rules keep it from blocking
// ordinary cricket talk ("better", "rotation", "they will kill them at the death"):
//   PREFIX  distinctive stems, matched at the START of a word only
//   EXACT   short or ambiguous words, matched as whole words (plus a few suffixes)
//   phrases patterns that need context, e.g. an insult aimed at "you"
export const ABUSE_PREFIX = [
  'fuck', 'phuck', 'motherfuck', 'bitch', 'bastard', 'asshole', 'arsehole', 'dumbass', 'jackass', 'dickhead', 'bullshit', 'whore', 'retard', 'wanker',
  'chutiy', 'chutia', 'chootiy', 'chutmarik', 'madarcho', 'madharcho', 'maderchod', 'behencho', 'bhencho', 'behnchod', 'bencho', 'bhosd', 'bhosad', 'haramkhor', 'haramzad',
];
export const ABUSE_EXACT = [
  'fuk', 'fck', 'shit', 'dick', 'cunt', 'slut', 'twat', 'prick', 'stfu', 'gtfo', 'mcbc',
  'gandu', 'gaandu', 'randi', 'harami', 'kutta', 'kutte', 'kutti', 'kamina', 'kamine', 'kaminey', 'lund', 'lauda', 'lawda', 'lavda', 'loda', 'lodu', 'jhaatu', 'jhatu', 'tatti',
];
export const HATE_EXACT = ['nigger', 'nigga', 'paki', 'katua', 'katwa', 'chamar', 'bhangi', 'chinki', 'faggot', 'kike', 'terrorist', 'jihadi'];
export const SUFFIXES = ['', 's', 'es', 'ty', 'ing', 'in', 'er', 'ers', 'ed', 'head', 'heads', 'face', 'y'];

const YOU = '(?:you|u|ur|your|youre|you re)';
const FILLER = '(?:(?:are|r|re|is|all|guys|people|such|a|an|the|so|very|really|just|absolute|absolutely|total|totally|complete|bloody|damn|one|big|stupid) )*';
const INSULT = '(?:idiots?|morons?|losers?|pathetic|trash|garbage|stupid|dumb|useless|clowns?|ugly|disgusting|scum|fools?|worthless|pigs?|dogs?)';
const GROUP = '(?:muslims?|hindus?|sikhs?|christians?|jews?|dalits?|brahmins?|pakistanis?|indians?|bangladeshis?|biharis?|madrasis?|blacks?|whites?|gays?|lesbians?|women|girls)';

export const THREATS = [
  /\b(?:kill|murder|stab|shoot|slap|hurt|burn|bomb|strangle) (?:you|u|ur|your family|your house)\b/,
  /\bi (?:will |ll |am going to |m going to |gonna |want to )+(?:kill|murder|stab|shoot|hurt) (?:him|her|them|someone)\b/,
  /\b(?:kill yourself|kys|go die|hope (?:you|u|he|she|they) (?:die|dies)|deserves? to die|i will find you|i know where you live)\b/,
  /\b(?:maar dunga|maar daalunga|jaan se maar|kaat dunga)\b/,
  /\brap(?:e|ed|ist|ing)\b/,
];
export const HATES = [
  new RegExp(`\\b(?:hate|kill|ban|deport|kick out|death to|down with) (?:all |the |these |those )*${GROUP}\\b`),
  new RegExp(`\\b${GROUP} (?:are|r|should|must) (?:all |so |such |just |be )*(?:trash|scum|dirty|animals?|dogs?|pigs?|terrorists?|thieves|filthy|die|leave|banned|killed|inferior|stupid|garbage)\\b`),
  /\bgo back to (?:pakistan|bangladesh|africa|china|your country)\b/,
];
export const INSULTS = [
  new RegExp(`\\b${YOU} ${FILLER}${INSULT}\\b`),
  /\byou (?:suck|stink|disgust me)\b/,
  /\bshut (?:the \w+ )?up\b/,
  /\bgo to hell\b/,
  /\b(?:tu|tum|tera|teri|abe|abey|oye|saala|saale|sala|sale) (?:\w+ ){0,2}(?:pagal|gadha|gadhe|bewakoof|bewkoof|nalayak|ullu|kutt[aei])\b/,
  /\bteri (?:maa|ma|behen|behan|bhen) (?:ki|ko|ka)\b/,
];
export const SEXUAL = [/\bporn\w*\b/, /\b(?:nudes?|blowjobs?|boobs?|xxx)\b/, /\bsend (?:me )?(?:your )?(?:nudes?|pics?)\b/];
// Run on the raw text: normalising would strip the punctuation that makes a link a link.
export const SPAM = [
  /https?:\/\//i,
  /\bwww\./i,
  /\b[a-z0-9-]+\.(?:com|net|xyz|top|win|bet|click|link|io|me|ru)\b/i,
  /\b(?:1xbet|dafabet|betway|parimatch|melbet|casinos?|satta|matka)\b/i,
  /\bbetting (?:tips?|apps?|sites?|id|group|channel)\b/i,
  /\b(?:join|dm|message|contact|whatsapp|telegram)\b.{0,25}(?:\+?\d[\d\s-]{8,}\d|\btelegram\b|\bwhatsapp\b)/i,
];
