// Fictional squads for the demo teams. Unknown teams get generated names.
const SQUADS: Record<string, string[]> = {
  'Mumbai Mavericks': [
    'Arjun Mehta', 'Kabir Rao', 'Vihaan Desai', 'Ishaan Kulkarni', 'Rohan Pillai', 'Aditya Nair',
    'Dev Malhotra', 'Siddharth Joshi', 'Yash Thakur', 'Pranav Iyer', 'Neel Chawla',
  ],
  'Chennai Chargers': [
    'Karthik Subramanian', 'Varun Raghavan', 'Aakash Menon', 'Harish Babu', 'Surya Prakash',
    'Naveen Krishnan', 'Gautham Rajan', 'Ashwin Selvam', 'Dinesh Murali', 'Lokesh Bala', 'Manoj Ganesan',
  ],
};

/** Eleven players in batting order. */
export function squad(team: string): string[] {
  return SQUADS[team] ?? Array.from({ length: 11 }, (_, i) => `${team} ${i + 1}`);
}

/** The five bowlers, rotating over by over so nobody bowls consecutive overs. */
export function bowlingAttack(team: string): string[] {
  return squad(team).slice(6);
}
