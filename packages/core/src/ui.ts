const color = !('NO_COLOR' in process.env) && Boolean(process.stdout.isTTY);
const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = paint('2');
const bold = paint('1');
const blue = paint('38;5;69');
const green = paint('32');
const yellow = paint('33');
const red = paint('31');

export const ui = {
  banner: (context: string) => console.log(`\n${blue('▲')} ${bold('NEXTPRESS')} ${dim(context)}\n`),
  step: (text: string) => console.log(`  ${blue('●')} ${text}`),
  done: (text: string) => console.log(`  ${green('✓')} ${text}`),
  warn: (text: string) => console.log(`  ${yellow('!')} ${text}`),
  fail: (text: string) => console.error(`  ${red('✕')} ${text}`),
  hint: (text: string) => console.log(`    ${dim(text)}`),
};
