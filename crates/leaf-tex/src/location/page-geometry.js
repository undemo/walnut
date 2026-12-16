// MuPDF exposes the inherited page transform and raw page dictionary through mutool.
var document = new PDFDocument(scriptArgs[0]);
for (var page = 0; page < document.countPages(); page++) {
    var node = document.findPage(page);
    var media;
    for (var depth = 0; node && depth < 128; depth++) {
        media = node.get("MediaBox");
        if (media) break;
        node = node.get("Parent");
    }
    if (!media) throw new Error("missing inherited MediaBox");
    var loaded = document.loadPage(page);
    var box = [];
    for (var i = 0; i < 4; i++) box.push(media.get(i).asNumber());
    print(JSON.stringify([box, loaded.getTransform(), loaded.getBounds ? loaded.getBounds() : loaded.bound()]));
}
