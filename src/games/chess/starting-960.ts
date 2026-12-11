export function startingFen960(number: number): string {
  if (!Number.isInteger(number) || number < 0 || number > 959) throw new Error("Chess960 position numbers range from 0 to 959.");
  const rank = Array<string>(8).fill("");
  const empty = () => rank.flatMap((piece, file) => piece ? [] : [file]);
  rank[(number % 4) * 2 + 1] = "B";
  rank[(Math.floor(number / 4) % 4) * 2] = "B";
  rank[empty()[Math.floor(number / 16) % 6]] = "Q";
  const files = empty();
  const pairs = files.flatMap((file, index) => files.slice(index + 1).map(other => [file, other]));
  const [first, second] = pairs[Math.floor(number / 96)];
  rank[first] = rank[second] = "N";
  const [leftRook, king, rightRook] = empty();
  rank[leftRook] = rank[rightRook] = "R";
  rank[king] = "K";
  const castling = String.fromCharCode(65 + rightRook, 65 + leftRook);
  const white = rank.join("");
  return `${white.toLowerCase()}/pppppppp/8/8/8/8/PPPPPPPP/${white} w ${castling}${castling.toLowerCase()} - 0 1`;
}
