// Stands in for jsPDF's optional html2canvas, canvg and dompurify dependencies.
// They serve its html() renderer, which this app never calls: the record is drawn
// with text operators. Left alone they add about 390 KB to what every device
// precaches. See the alias in vite.config.ts.
export default undefined;
