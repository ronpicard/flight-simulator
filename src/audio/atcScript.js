// Scripted LaGuardia radio traffic: the single source of truth for the generated clips
// (scripts/generate-atc-audio.mjs) and the on-screen captions (src/audio/atc.js).
// Pure data, no browser or Node dependencies.
//
// `text` is what the synthesized voice speaks (numbers the aviation way); `caption` is the
// written form shown on screen.

export const FREQ = {
  atis: 127.05,
  tower: 118.7,
  ground: 121.7,
  departure: 120.4,
  approach: 132.7, // unused in the scenario
  guard: 121.5, // silent
};

export const FREQ_NAMES = {
  [FREQ.atis]: 'LGA ATIS',
  [FREQ.tower]: 'LGA Tower',
  [FREQ.ground]: 'LGA Ground',
  [FREQ.departure]: 'NY Departure',
  [FREQ.approach]: 'NY Approach',
  [FREQ.guard]: 'Guard',
};

export function freqLabel(freq) {
  const name = FREQ_NAMES[freq];
  return name ? `${name} ${freq.toFixed(2)}` : freq.toFixed(2);
}

export const SPEAKERS = ['tower', 'ground', 'departure', 'atis', 'pilot', 'player'];

export const PLAYER_CALLSIGN = 'N172FS';
export const PLAYER_SPOKEN = 'Skyhawk one seven two Foxtrot Sierra';
export const PLAYER_SPOKEN_SHORT = 'Skyhawk two Foxtrot Sierra';

// Traffic callsigns (ids match the traffic module's events).
export const CALLSIGNS = {
  DAL1287: { spoken: 'Delta twelve eighty-seven', written: 'Delta 1287' },
  AAL342: { spoken: 'American three forty-two', written: 'American 342' },
  JBU619: { spoken: 'JetBlue six nineteen', written: 'JetBlue 619' },
  UAL520: { spoken: 'United five twenty', written: 'United 520' },
  RPA4512: { spoken: 'Brickyard forty-five twelve', written: 'Brickyard 4512' },
  SWA2207: { spoken: 'Southwest twenty-two zero seven', written: 'Southwest 2207' },
  EDV5096: { spoken: 'Endeavor fifty ninety-six', written: 'Endeavor 5096' },
  ACA717: { spoken: 'Air Canada seven seventeen', written: 'Air Canada 717' },
};

export function createAvionics() {
  return {
    radioOn: true, // COM radio power; on at start, the pilot can switch it off in the ATC menu
    com1: { active: 118.7, standby: 127.05 },
    nav1: { active: 113.1, standby: 115.9 },
    xpdr: { code: '1200', mode: 'ALT' },
    kollsmanInHg: 30.12,
    headingBug: 310,
    obsDeg: 310,
  };
}

// macOS system voices (see `say -v '?'`).
export const VOICES = {
  tower: 'Reed (English (US))',
  ground: 'Eddy (English (US))',
  departure: 'Rocko (English (US))',
  atis: 'Kathy',
  player: 'Samantha',
  pilots: ['Daniel', 'Karen', 'Moira', 'Flo (English (US))'],
};

// Words per minute passed to `say -r`.
export const RATES = {
  tower: 225,
  ground: 230,
  departure: 235,
  atis: 195,
  pilot: 205,
  player: 200,
};

export const LINES = [];

function line(id, freq, speaker, text, caption, pilotIndex = 0) {
  const voice = speaker === 'pilot' ? VOICES.pilots[pilotIndex % VOICES.pilots.length] : VOICES[speaker];
  LINES.push({ id, freq, speaker, voice, rate: RATES[speaker], text, caption });
}

// ---------------------------------------------------------------- ATIS

line(
  'atis-kilo',
  FREQ.atis,
  'atis',
  'LaGuardia Airport information Kilo. One seven five two Zulu weather. Wind three one zero at eight. Visibility one zero. ' +
    'Few clouds at four thousand five hundred. Temperature two two, dew point one two. Altimeter three zero one two. ' +
    'I L S runway two two approach in use. Landing runway two two, departing runway three one. ' +
    'Bird activity reported in the vicinity of the airport. Advise on initial contact you have information Kilo.',
  'LaGuardia Airport information Kilo. 1752Z weather. Wind 310 at 8. Visibility 10. Few clouds at 4,500. ' +
    'Temperature 22, dew point 12. Altimeter 30.12. ILS Rwy 22 approach in use. Landing Rwy 22, departing Rwy 31. ' +
    'Bird activity reported in the vicinity of the airport. Advise on initial contact you have information Kilo.',
);

// ---------------------------------------------------------------- Traffic (Tower 118.7)
// Per callsign: check-in, landing clearance (+ readback), touchdown call (+ readback),
// and a later check-in with Ground (+ reply).

const TRAFFIC_SCRIPT = {
  DAL1287: {
    checkin: ['LaGuardia Tower, Delta twelve eighty-seven, I L S two two.', 'LaGuardia Tower, Delta 1287, ILS 22.'],
    clearance: [
      'Delta twelve eighty-seven, LaGuardia Tower, wind three one zero at eight, runway two two, cleared to land.',
      'Delta 1287, LaGuardia Tower, wind 310 at 8, Rwy 22, cleared to land.',
    ],
    clearanceRb: ['Cleared to land two two, Delta twelve eighty-seven.', 'Cleared to land 22, Delta 1287.'],
    touchdown: [
      'Delta twelve eighty-seven, turn left next high-speed, contact Ground point seven.',
      'Delta 1287, turn left next high-speed, contact Ground point 7.',
    ],
    touchdownRb: [
      'Left next high-speed, Ground point seven, Delta twelve eighty-seven.',
      'Left next high-speed, Ground point 7, Delta 1287.',
    ],
    ground: ['LaGuardia Ground, Delta twelve eighty-seven, clear of two two at Echo, with you.', 'LaGuardia Ground, Delta 1287, clear of 22 at Echo, with you.'],
    groundReply: [
      'Delta twelve eighty-seven, LaGuardia Ground, taxi to the gate via Charlie.',
      'Delta 1287, LaGuardia Ground, taxi to the gate via C.',
    ],
  },
  AAL342: {
    checkin: [
      'LaGuardia Tower, American three forty-two, five miles out, I L S two two.',
      'LaGuardia Tower, American 342, 5 miles out, ILS 22.',
    ],
    clearance: [
      'American three forty-two, LaGuardia Tower, runway two two, wind three one zero at eight, traffic to depart three one, cleared to land.',
      'American 342, LaGuardia Tower, Rwy 22, wind 310 at 8, traffic to depart 31, cleared to land.',
    ],
    clearanceRb: ['Cleared to land two two, American three forty-two.', 'Cleared to land 22, American 342.'],
    touchdown: [
      'American three forty-two, turn left next high-speed, contact Ground point seven, good day.',
      'American 342, turn left next high-speed, contact Ground point 7, good day.',
    ],
    touchdownRb: ['Left at high-speed, point seven, American three forty-two.', 'Left at high-speed, point 7, American 342.'],
    ground: ['Ground, American three forty-two, off at Bravo, with you.', 'Ground, American 342, off at Bravo, with you.'],
    groundReply: [
      'American three forty-two, LaGuardia Ground, taxi to gate via Bravo, Mike, hold short of runway four.',
      'American 342, LaGuardia Ground, taxi to gate via B, M, hold short of Rwy 4.',
    ],
  },
  JBU619: {
    checkin: ['Tower, JetBlue six nineteen, established I L S two two.', 'Tower, JetBlue 619, established ILS 22.'],
    clearance: [
      'JetBlue six nineteen, LaGuardia Tower, number two following a Boeing seven three seven on two mile final, runway two two, cleared to land, wind three one zero at eight.',
      'JetBlue 619, LaGuardia Tower, number 2 following a Boeing 737 on 2 mile final, Rwy 22, cleared to land, wind 310 at 8.',
    ],
    clearanceRb: ['Number two, cleared to land two two, JetBlue six nineteen.', 'Number 2, cleared to land 22, JetBlue 619.'],
    touchdown: [
      'JetBlue six nineteen, turn left next high-speed, then contact Ground point seven.',
      'JetBlue 619, turn left next high-speed, then contact Ground point 7.',
    ],
    touchdownRb: ['Left next, Ground point seven, JetBlue six nineteen.', 'Left next, Ground point 7, JetBlue 619.'],
    ground: ['LaGuardia Ground, JetBlue six nineteen, clear of the runway, with you.', 'LaGuardia Ground, JetBlue 619, clear of the runway, with you.'],
    groundReply: [
      'JetBlue six nineteen, Ground, taxi to the ramp via Zulu, Charlie.',
      'JetBlue 619, Ground, taxi to the ramp via Z, C.',
    ],
  },
  UAL520: {
    checkin: ['LaGuardia Tower, United five twenty, with you, I L S two two approach.', 'LaGuardia Tower, United 520, with you, ILS 22 approach.'],
    clearance: [
      'United five twenty, LaGuardia Tower, continue, runway two two, cleared to land, wind three one zero at eight.',
      'United 520, LaGuardia Tower, continue, Rwy 22, cleared to land, wind 310 at 8.',
    ],
    clearanceRb: ['Cleared to land, United five twenty.', 'Cleared to land, United 520.'],
    touchdown: [
      'United five twenty, turn left at Echo, contact Ground point seven.',
      'United 520, turn left at Echo, contact Ground point 7.',
    ],
    touchdownRb: ['Left at Echo, point seven, United five twenty.', 'Left at Echo, point 7, United 520.'],
    ground: ['Ground, United five twenty, with you at Echo.', 'Ground, United 520, with you at Echo.'],
    groundReply: [
      'United five twenty, LaGuardia Ground, taxi to gate via Echo, Alpha.',
      'United 520, LaGuardia Ground, taxi to gate via E, A.',
    ],
  },
  RPA4512: {
    checkin: ['Tower, Brickyard forty-five twelve, I L S two two, with you.', 'Tower, Brickyard 4512, ILS 22, with you.'],
    clearance: [
      'Brickyard forty-five twelve, LaGuardia Tower, wind three one zero at eight, cleared to land runway two two. Traffic to depart three one, a Citation.',
      'Brickyard 4512, LaGuardia Tower, wind 310 at 8, cleared to land Rwy 22. Traffic to depart 31, a Citation.',
    ],
    clearanceRb: ['Cleared to land two two, looking for the Citation, Brickyard forty-five twelve.', 'Cleared to land 22, looking for the Citation, Brickyard 4512.'],
    touchdown: [
      'Brickyard forty-five twelve, turn left next high-speed, contact Ground point seven.',
      'Brickyard 4512, turn left next high-speed, contact Ground point 7.',
    ],
    touchdownRb: ['Left next high-speed, point seven, Brickyard forty-five twelve.', 'Left next high-speed, point 7, Brickyard 4512.'],
    ground: ['LaGuardia Ground, Brickyard forty-five twelve, clear of two two, taxi to the ramp.', 'LaGuardia Ground, Brickyard 4512, clear of 22, taxi to the ramp.'],
    groundReply: [
      'Brickyard forty-five twelve, Ground, taxi via Bravo, Papa, to the ramp.',
      'Brickyard 4512, Ground, taxi via B, P, to the ramp.',
    ],
  },
  SWA2207: {
    checkin: [
      'LaGuardia Tower, Southwest twenty-two zero seven, five mile final, two two.',
      'LaGuardia Tower, Southwest 2207, 5 mile final, 22.',
    ],
    clearance: [
      'Southwest twenty-two zero seven, LaGuardia Tower, wind three one zero at eight, runway two two, cleared to land.',
      'Southwest 2207, LaGuardia Tower, wind 310 at 8, Rwy 22, cleared to land.',
    ],
    clearanceRb: ['Cleared to land, Southwest twenty-two zero seven.', 'Cleared to land, Southwest 2207.'],
    touchdown: [
      'Southwest twenty-two zero seven, turn left next high-speed, contact Ground point seven, good day.',
      'Southwest 2207, turn left next high-speed, contact Ground point 7, good day.',
    ],
    touchdownRb: ['Next left, point seven, Southwest twenty-two zero seven.', 'Next left, point 7, Southwest 2207.'],
    ground: ['LaGuardia Ground, Southwest twenty-two zero seven, clear of two two at Bravo.', 'LaGuardia Ground, Southwest 2207, clear of 22 at Bravo.'],
    groundReply: [
      'Southwest twenty-two zero seven, Ground, taxi to gate via Bravo, Charlie.',
      'Southwest 2207, Ground, taxi to gate via B, C.',
    ],
  },
  EDV5096: {
    checkin: [
      'LaGuardia Tower, Endeavor fifty ninety-six, I L S two two, with the numbers.',
      'LaGuardia Tower, Endeavor 5096, ILS 22, with the numbers.',
    ],
    clearance: [
      'Endeavor fifty ninety-six, LaGuardia Tower, number one, runway two two, cleared to land, wind three one zero at eight.',
      'Endeavor 5096, LaGuardia Tower, number 1, Rwy 22, cleared to land, wind 310 at 8.',
    ],
    clearanceRb: ['Number one, cleared to land two two, Endeavor fifty ninety-six.', 'Number 1, cleared to land 22, Endeavor 5096.'],
    touchdown: [
      'Endeavor fifty ninety-six, turn left next high-speed, contact Ground point seven.',
      'Endeavor 5096, turn left next high-speed, contact Ground point 7.',
    ],
    touchdownRb: ['Left high-speed, Ground point seven, Endeavor fifty ninety-six.', 'Left high-speed, Ground point 7, Endeavor 5096.'],
    ground: ['Ground, Endeavor fifty ninety-six, clear of the runway.', 'Ground, Endeavor 5096, clear of the runway.'],
    groundReply: [
      'Endeavor fifty ninety-six, LaGuardia Ground, taxi to the ramp via Echo, Mike.',
      'Endeavor 5096, LaGuardia Ground, taxi to the ramp via E, M.',
    ],
  },
  ACA717: {
    checkin: ['LaGuardia Tower, Air Canada seven seventeen, I L S two two, with you.', 'LaGuardia Tower, Air Canada 717, ILS 22, with you.'],
    clearance: [
      'Air Canada seven seventeen, LaGuardia Tower, number two behind an Airbus on short final, runway two two, wind three one zero at eight, cleared to land.',
      'Air Canada 717, LaGuardia Tower, number 2 behind an Airbus on short final, Rwy 22, wind 310 at 8, cleared to land.',
    ],
    clearanceRb: ['Cleared to land two two, number two, Air Canada seven seventeen.', 'Cleared to land 22, number 2, Air Canada 717.'],
    touchdown: [
      'Air Canada seven seventeen, turn left next high-speed, contact Ground point seven.',
      'Air Canada 717, turn left next high-speed, contact Ground point 7.',
    ],
    touchdownRb: ['Left next high-speed, point seven, Air Canada seven seventeen.', 'Left next high-speed, point 7, Air Canada 717.'],
    ground: ['LaGuardia Ground, Air Canada seven seventeen, clear of two two, with you.', 'LaGuardia Ground, Air Canada 717, clear of 22, with you.'],
    groundReply: [
      'Air Canada seven seventeen, Ground, taxi to gate via Alpha, Bravo.',
      'Air Canada 717, Ground, taxi to gate via A, B.',
    ],
  },
};

export function trafficLineIds(callsign) {
  const p = `tfc-${callsign}`;
  return {
    checkin: `${p}-checkin`,
    clearance: `${p}-clearance`,
    clearanceRb: `${p}-clearance-rb`,
    touchdown: `${p}-touchdown`,
    touchdownRb: `${p}-touchdown-rb`,
    ground: `${p}-ground`,
    groundReply: `${p}-ground-reply`,
  };
}

Object.keys(CALLSIGNS).forEach((cs, i) => {
  const s = TRAFFIC_SCRIPT[cs];
  const ids = trafficLineIds(cs);
  line(ids.checkin, FREQ.tower, 'pilot', s.checkin[0], s.checkin[1], i);
  line(ids.clearance, FREQ.tower, 'tower', s.clearance[0], s.clearance[1]);
  line(ids.clearanceRb, FREQ.tower, 'pilot', s.clearanceRb[0], s.clearanceRb[1], i);
  line(ids.touchdown, FREQ.tower, 'tower', s.touchdown[0], s.touchdown[1]);
  line(ids.touchdownRb, FREQ.tower, 'pilot', s.touchdownRb[0], s.touchdownRb[1], i);
  line(ids.ground, FREQ.ground, 'pilot', s.ground[0], s.ground[1], i);
  line(ids.groundReply, FREQ.ground, 'ground', s.groundReply[0], s.groundReply[1]);
});

// ---------------------------------------------------------------- Ground background (121.7)
// Each exchange is [speaker, text, caption] pairs, played in order.

const GROUND_SCRIPT = [
  [
    ['ground', 'Delta nineteen oh four, LaGuardia Ground, runway three one, taxi via Bravo, Alpha, hold short of runway four.', 'Delta 1904, LaGuardia Ground, Rwy 31, taxi via B, A, hold short of Rwy 4.'],
    ['pilot', 'Bravo, Alpha, hold short of four, Delta nineteen oh four.', 'B, A, hold short of 4, Delta 1904.'],
  ],
  [
    ['pilot', 'LaGuardia Ground, Spirit four sixty-one, gate Bravo twelve, request push and taxi, with Kilo.', 'LaGuardia Ground, Spirit 461, gate B12, request push and taxi, with Kilo.'],
    ['ground', 'Spirit four sixty-one, LaGuardia Ground, push approved, tail south, advise ready to taxi.', 'Spirit 461, LaGuardia Ground, push approved, tail south, advise ready to taxi.'],
  ],
  [
    ['ground', 'Citation four two Echo Whiskey, LaGuardia Ground, taxi to runway three one via Zulu, Bravo, Mike.', 'Citation 42EW, LaGuardia Ground, taxi to Rwy 31 via Z, B, M.'],
    ['pilot', 'Zulu, Bravo, Mike, runway three one, four two Echo Whiskey.', 'Z, B, M, Rwy 31, 42EW.'],
  ],
  [
    ['ground', 'American eleven ten, LaGuardia Ground, taxi via Papa, Bravo, hold short of runway four.', 'American 1110, LaGuardia Ground, taxi via P, B, hold short of Rwy 4.'],
    ['pilot', 'Papa, Bravo, hold short of four, American eleven ten.', 'P, B, hold short of 4, American 1110.'],
  ],
  [
    ['ground', 'Southwest seven eighty-one, LaGuardia Ground, monitor Tower, one one eight point seven.', 'Southwest 781, LaGuardia Ground, monitor Tower, 118.7.'],
    ['pilot', 'Monitor Tower, one eighteen seven, Southwest seven eighty-one.', 'Monitor Tower, 118.7, Southwest 781.'],
  ],
  [
    ['ground', 'Air Canada eight oh two, hold position, traffic crossing ahead on Bravo.', 'Air Canada 802, hold position, traffic crossing ahead on B.'],
    ['pilot', 'Holding position, Air Canada eight oh two.', 'Holding position, Air Canada 802.'],
  ],
  [
    ['pilot', 'LaGuardia Ground, Republic forty-nine twelve, ready to taxi, with Kilo.', 'LaGuardia Ground, Republic 4912, ready to taxi, with Kilo.'],
    ['ground', 'Republic forty-nine twelve, LaGuardia Ground, runway three one, taxi via Echo, Bravo, hold short of Alpha.', 'Republic 4912, LaGuardia Ground, Rwy 31, taxi via E, B, hold short of A.'],
  ],
  [
    ['ground', 'United twenty-four forty, LaGuardia Ground, taxi to the ramp via Mike, Zulu.', 'United 2440, LaGuardia Ground, taxi to the ramp via M, Z.'],
    ['pilot', 'Mike, Zulu to the ramp, United twenty-four forty.', 'M, Z to the ramp, United 2440.'],
  ],
  [
    ['ground', 'Endeavor forty-two seventy, LaGuardia Ground, runway three one, taxi via Echo, Bravo, Mike, cross runway four at Bravo.', 'Endeavor 4270, LaGuardia Ground, Rwy 31, taxi via E, B, M, cross Rwy 4 at B.'],
    ['pilot', 'Echo, Bravo, Mike, cross four at Bravo, Endeavor forty-two seventy.', 'E, B, M, cross 4 at B, Endeavor 4270.'],
  ],
  [
    ['pilot', 'LaGuardia Ground, Cherokee eight three one Whiskey Papa, at the south ramp, request taxi, V F R to the northeast, with Kilo.', 'LaGuardia Ground, Cherokee 831WP, at the south ramp, request taxi, VFR to the northeast, with Kilo.'],
    ['ground', 'Cherokee eight three one Whiskey Papa, LaGuardia Ground, runway three one, taxi via Alpha, Bravo, hold short of runway three one.', 'Cherokee 831WP, LaGuardia Ground, Rwy 31, taxi via A, B, hold short of Rwy 31.'],
  ],
  [
    ['ground', 'JetBlue eleven forty, LaGuardia Ground, hold short of Alpha, give way to the Airbus from your right.', 'JetBlue 1140, LaGuardia Ground, hold short of A, give way to the Airbus from your right.'],
    ['pilot', 'Hold short of Alpha, giving way, JetBlue eleven forty.', 'Hold short of A, giving way, JetBlue 1140.'],
  ],
  [
    ['ground', 'American six twelve, LaGuardia Ground, contact Tower one one eight point seven when ready.', 'American 612, LaGuardia Ground, contact Tower 118.7 when ready.'],
    ['pilot', 'Tower one eighteen seven, American six twelve.', 'Tower 118.7, American 612.'],
  ],
];

export const GROUND_EXCHANGES = GROUND_SCRIPT.map((exchange, i) =>
  exchange.map(([speaker, text, caption], j) => {
    const id = `gnd-${String(i + 1).padStart(2, '0')}-${j === 0 ? 'a' : 'b'}`;
    line(id, FREQ.ground, speaker, text, caption, i + j);
    return id;
  }),
);

// ---------------------------------------------------------------- Departure background (120.4)

const DEPARTURE_SCRIPT = [
  [
    ['pilot', 'New York Departure, Delta twelve ninety, one thousand six hundred, climbing five thousand.', 'New York Departure, Delta 1290, 1,600, climbing 5,000.'],
    ['departure', 'Delta twelve ninety, New York Departure, radar contact, climb and maintain five thousand.', 'Delta 1290, New York Departure, radar contact, climb and maintain 5,000.'],
  ],
  [
    ['departure', 'JetBlue sixty-two forty, turn left heading two six zero, vector for traffic.', 'JetBlue 6240, turn left heading 260, vector for traffic.'],
    ['pilot', 'Left two six zero, JetBlue sixty-two forty.', 'Left 260, JetBlue 6240.'],
  ],
  [
    ['departure', 'American fifty-seven oh one, contact New York Center one three two point six five, good day.', 'American 5701, contact New York Center 132.65, good day.'],
    ['pilot', 'One three two point six five, American fifty-seven oh one, good day.', '132.65, American 5701, good day.'],
  ],
  [
    ['departure', 'Southwest nineteen sixty, climb and maintain eight thousand, turn right heading three six zero.', 'Southwest 1960, climb and maintain 8,000, turn right heading 360.'],
    ['pilot', 'Up to eight thousand, right three six zero, Southwest nineteen sixty.', 'Up to 8,000, right 360, Southwest 1960.'],
  ],
  [
    ['departure', 'Endeavor thirty-eight twelve, radar contact, proceed on course, climb and maintain six thousand.', 'Endeavor 3812, radar contact, proceed on course, climb and maintain 6,000.'],
    ['pilot', 'On course, climb and maintain six thousand, Endeavor thirty-eight twelve.', 'On course, climb and maintain 6,000, Endeavor 3812.'],
  ],
  [
    ['departure', 'Air Canada eight oh two, turn left heading two four zero, climb and maintain four thousand.', 'Air Canada 802, turn left heading 240, climb and maintain 4,000.'],
    ['pilot', 'Left two four zero, four thousand, Air Canada eight oh two.', 'Left 240, 4,000, Air Canada 802.'],
  ],
  [
    ['departure', 'Citation four two Echo Whiskey, New York Departure, radar contact, squawk five zero three seven, remain clear of Class Bravo airspace.', 'Citation 42EW, New York Departure, radar contact, squawk 5037, remain clear of Class Bravo airspace.'],
    ['pilot', 'Squawk five zero three seven, remain clear of Bravo, four two Echo Whiskey.', 'Squawk 5037, remain clear of Bravo, 42EW.'],
  ],
];

export const DEPARTURE_EXCHANGES = DEPARTURE_SCRIPT.map((exchange, i) =>
  exchange.map(([speaker, text, caption], j) => {
    const id = `dep-${String(i + 1).padStart(2, '0')}-${j === 0 ? 'a' : 'b'}`;
    line(id, FREQ.departure, speaker, text, caption, i + j + 1);
    return id;
  }),
);

// ---------------------------------------------------------------- Player flow

// (a) Ready for departure
line(
  'pl-ready',
  FREQ.tower,
  'player',
  'LaGuardia Tower, Skyhawk one seven two Foxtrot Sierra, runway three one, ready for departure, V F R to the Hudson River, with Kilo.',
  'LaGuardia Tower, Skyhawk 172FS, Rwy 31, ready for departure, VFR to the Hudson River, with Kilo.',
);
line(
  'tw-takeoff-clear',
  FREQ.tower,
  'tower',
  'Skyhawk one seven two Foxtrot Sierra, LaGuardia Tower, wind three one zero at eight, runway three one, cleared for takeoff, fly runway heading, maintain at or below one thousand five hundred.',
  'Skyhawk 172FS, LaGuardia Tower, wind 310 at 8, Rwy 31, cleared for takeoff, fly runway heading, maintain at or below 1,500.',
);
line(
  'pl-ready-rb',
  FREQ.tower,
  'player',
  'Cleared for takeoff runway three one, runway heading, at or below one thousand five hundred, Skyhawk one seven two Foxtrot Sierra.',
  'Cleared for takeoff Rwy 31, runway heading, at or below 1,500, Skyhawk 172FS.',
);

// (b) Takeoff roll without clearance
line(
  'tw-no-clearance',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, you were not cleared for takeoff. Possible pilot deviation, advise you call the Tower when able.',
  'Skyhawk 2FS, you were not cleared for takeoff. Possible pilot deviation, advise you call the Tower when able.',
);
line(
  'pl-no-clearance-rb',
  FREQ.tower,
  'player',
  'Roger, Skyhawk two Foxtrot Sierra, sorry about that.',
  'Roger, Skyhawk 2FS, sorry about that.',
);

// (c) Handoff to departure
line(
  'tw-handoff',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, turn left heading two six zero, contact New York Departure one two zero point four, good day.',
  'Skyhawk 2FS, turn left heading 260, contact New York Departure 120.4, good day.',
);
line(
  'pl-handoff-rb',
  FREQ.tower,
  'player',
  'Left heading two six zero, New York Departure one two zero point four, Skyhawk two Foxtrot Sierra.',
  'Left heading 260, New York Departure 120.4, Skyhawk 2FS.',
);

// (d) Departure check-in; the sim then sets the transponder code to 4521
export const SQUAWK_CODE = '4521';
line(
  'pl-dep-checkin',
  FREQ.departure,
  'player',
  'New York Departure, Skyhawk one seven two Foxtrot Sierra, one thousand five hundred.',
  'New York Departure, Skyhawk 172FS, 1,500.',
);
line(
  'dp-radar-contact',
  FREQ.departure,
  'departure',
  'Skyhawk two Foxtrot Sierra, New York Departure, radar contact, squawk four five two one, proceed to the Hudson River, remain clear of Class Bravo airspace, altimeter three zero one two.',
  'Skyhawk 2FS, New York Departure, radar contact, squawk 4521, proceed to the Hudson River, remain clear of Class Bravo airspace, altimeter 30.12.',
);
line(
  'pl-radar-rb',
  FREQ.departure,
  'player',
  'Squawk four five two one, proceed to the Hudson River, remain clear of Bravo, altimeter three zero one two, Skyhawk two Foxtrot Sierra.',
  'Squawk 4521, proceed to the Hudson River, remain clear of Bravo, altimeter 30.12, Skyhawk 2FS.',
);

// (e) Return
line(
  'pl-return-request',
  FREQ.tower,
  'player',
  'LaGuardia Tower, Skyhawk two Foxtrot Sierra, request full stop landing.',
  'LaGuardia Tower, Skyhawk 2FS, request full stop landing.',
);
line(
  'tw-straight-in',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, make straight-in runway three one, report two mile final.',
  'Skyhawk 2FS, make straight-in Rwy 31, report 2 mile final.',
);
line(
  'pl-straight-in-rb',
  FREQ.tower,
  'player',
  'Straight-in runway three one, wilco, Skyhawk two Foxtrot Sierra.',
  'Straight-in Rwy 31, wilco, Skyhawk 2FS.',
);
line(
  'pl-two-mile',
  FREQ.tower,
  'player',
  'LaGuardia Tower, Skyhawk two Foxtrot Sierra, two mile final.',
  'LaGuardia Tower, Skyhawk 2FS, 2 mile final.',
);
line(
  'tw-cleared-land',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, runway three one, cleared to land, wind three one zero at eight.',
  'Skyhawk 2FS, Rwy 31, cleared to land, wind 310 at 8.',
);
line(
  'pl-cleared-land-rb',
  FREQ.tower,
  'player',
  'Cleared to land runway three one, Skyhawk two Foxtrot Sierra.',
  'Cleared to land Rwy 31, Skyhawk 2FS.',
);

// (f) After landing
line(
  'tw-after-landing',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, turn right next taxiway, contact Ground point seven.',
  'Skyhawk 2FS, turn right next taxiway, contact Ground point 7.',
);
line(
  'pl-after-landing-rb',
  FREQ.tower,
  'player',
  'Right next taxiway, Ground point seven, Skyhawk two Foxtrot Sierra.',
  'Right next taxiway, Ground point 7, Skyhawk 2FS.',
);

// (g) Radio check and say again
line(
  'pl-radio-check',
  FREQ.tower,
  'player',
  'LaGuardia Tower, Skyhawk one seven two Foxtrot Sierra, radio check.',
  'LaGuardia Tower, Skyhawk 172FS, radio check.',
);
line(
  'tw-radio-check',
  FREQ.tower,
  'tower',
  'Skyhawk two Foxtrot Sierra, LaGuardia Tower, loud and clear.',
  'Skyhawk 2FS, LaGuardia Tower, loud and clear.',
);
line(
  'pl-say-again-twr',
  FREQ.tower,
  'player',
  'LaGuardia Tower, Skyhawk two Foxtrot Sierra, say again.',
  'LaGuardia Tower, Skyhawk 2FS, say again.',
);
line(
  'pl-say-again-dep',
  FREQ.departure,
  'player',
  'New York Departure, Skyhawk two Foxtrot Sierra, say again.',
  'New York Departure, Skyhawk 2FS, say again.',
);

export const LINE_BY_ID = new Map(LINES.map((l) => [l.id, l]));
