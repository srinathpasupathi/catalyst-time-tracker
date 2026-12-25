'use strict';
// CSV that is safe to open in a spreadsheet.
//
// A spreadsheet runs a cell that starts with = + - or @ as a formula, so text like
// that gets an apostrophe in front. The same happens after a semicolon, a tab or a
// line break inside a text: a spreadsheet that is set to semicolons would split
// the text there and start a new cell.
const safe = (text) => text.replace(/(^|[;\t\r\n])(\s*)(?=[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/g, "$1$2'");

const csvCell = (value) => `"${(typeof value === 'number' ? String(value) : safe(String(value))).replaceAll('"', '""')}"`;
const csvRow = (cells) => `${cells.map(csvCell).join(',')}\r\n`;

module.exports = { csvCell, csvRow };
