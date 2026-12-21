// Fictional teams and players for the demo match. No real players or franchises.
// `bat` is a 0..1 batting skill used by the simulator; `bowl` marks who can bowl.

const team = (key, name, short, color, players) => ({
  key,
  name,
  short,
  color,
  players: players.map(([name, bat, bowl = null, wk = false]) => ({ name, bat, bowl, wk })),
});

export const TEAMS = [
  team('DEC', 'Deccan Dynamos', 'DEC', '#f59e0b', [
    ['Arjun Rao', 0.82],
    ['Vikram Iyer', 0.78],
    ['Siddharth Menon', 0.8],
    ['Karthik Reddy', 0.72, null, true],
    ['Rahul Nair', 0.7, 'spin'],
    ['Aditya Kulkarni', 0.62, 'pace'],
    ['Imran Shaikh', 0.55, 'spin'],
    ['Pranav Joshi', 0.42, 'pace'],
    ['Harsh Patil', 0.35, 'spin'],
    ['Naveen Kumar', 0.25, 'pace'],
    ['Zaheer Qureshi', 0.2, 'pace'],
  ]),
  team('HIM', 'Himalayan Hawks', 'HIM', '#38bdf8', [
    ['Rohan Thakur', 0.8],
    ['Kabir Negi', 0.76],
    ['Ankit Rawat', 0.79],
    ['Dev Bisht', 0.7, null, true],
    ['Manav Chauhan', 0.68, 'pace'],
    ['Yash Pathania', 0.6, 'spin'],
    ['Tenzin Dorje', 0.52, 'spin'],
    ['Arnav Sharma', 0.4, 'pace'],
    ['Gurpreet Gill', 0.33, 'pace'],
    ['Lakshay Rana', 0.26, 'spin'],
    ['Sahil Kaul', 0.2, 'pace'],
  ]),
  team('CYC', 'Coastal Cyclones', 'CYC', '#34d399', [
    ['Anirudh Pillai', 0.81],
    ['Joel DSouza', 0.77],
    ['Sanjay Shetty', 0.75],
    ['Faiz Khan', 0.71, null, true],
    ['Nikhil Hegde', 0.69, 'pace'],
    ['Rishi Kamath', 0.6, 'spin'],
    ['Aakash Fernandes', 0.54, 'pace'],
    ['Omkar Naik', 0.41, 'spin'],
    ['Shreyas Bhat', 0.34, 'pace'],
    ['Varun Gowda', 0.25, 'spin'],
    ['Melvin Pinto', 0.2, 'pace'],
  ]),
  team('THR', 'Thar Titans', 'THR', '#f472b6', [
    ['Mahendra Rathore', 0.8],
    ['Jai Shekhawat', 0.78],
    ['Kunal Bishnoi', 0.76],
    ['Vivek Choudhary', 0.7, null, true],
    ['Ravi Meena', 0.67, 'spin'],
    ['Tushar Jat', 0.6, 'pace'],
    ['Abhishek Saini', 0.53, 'pace'],
    ['Hemant Gurjar', 0.4, 'spin'],
    ['Dinesh Poonia', 0.33, 'pace'],
    ['Sunil Charan', 0.25, 'pace'],
    ['Parth Vyas', 0.2, 'spin'],
  ]),
];

const VENUES = [
  'Krikbuzz Oval, Bengaluru',
  'Marine Drive Stadium, Mumbai',
  'Lake Gardens Ground, Kolkata',
  'Pink City Arena, Jaipur',
  'Hill View Ground, Dharamshala',
];

const PAIRS = [
  [0, 1],
  [2, 3],
  [0, 2],
  [1, 3],
  [0, 3],
  [1, 2],
];

/**
 * Game setup is a pure function of the game number, so every server instance
 * and every browser can rebuild the same starting state without extra lookups.
 */
export function gameSetup(game, maxOvers) {
  const [a, b] = PAIRS[(game - 1) % PAIRS.length];
  const teams = [TEAMS[a], TEAMS[b]];
  const tossWinner = (game * 7) % 2;
  const electedToBat = (game * 13) % 3 !== 0;
  const battingFirst = electedToBat ? tossWinner : 1 - tossWinner;
  return {
    game,
    maxOvers,
    venue: VENUES[(game - 1) % VENUES.length],
    teams,
    battingFirst,
    toss: `${teams[tossWinner].name} won the toss and chose to ${electedToBat ? 'bat' : 'bowl'}`,
  };
}
