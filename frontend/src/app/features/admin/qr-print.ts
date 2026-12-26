/**
 * Hoja para imprimir el QR de una mesa. El nombre lo escribe una persona, así
 * que entra SIEMPRE como texto (textContent), nunca dentro del HTML: antes un
 * nombre con código se ejecutaba con la sesión de quien imprimía (5.31 #2).
 */
export function writeQrSheet(doc: Document, sheet: { code: string; name?: string | null; img: string }, ready: () => void): void {
  doc.write(`<!doctype html><html><head><title></title><style>
      body{font-family:system-ui,sans-serif;text-align:center;padding:32px;}
      h1{margin:0 0 4px;} p{color:#555;margin:0 0 24px;} img{width:320px;height:320px;}
    </style></head><body>
      <h1></h1>
      <p>Escaneá para pedir</p>
      <img alt="" />
    </body></html>`);
  doc.close();
  doc.title = `QR ${sheet.code}`;
  doc.querySelector('h1')!.textContent = sheet.name || `Mesa ${sheet.code}`;
  const img = doc.querySelector('img')!;
  img.onload = ready; // recién con el QR dibujado, para no imprimir la hoja sin él
  img.src = sheet.img;
}
