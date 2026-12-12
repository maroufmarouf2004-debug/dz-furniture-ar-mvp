# نماذج 3D حقيقية (اختياري)

ضع هنا ملفات `.glb` (أندرويد/ويب) و`.usdz` (آيفون Quick Look) ثم اربطها في `data/catalog.json`:

```json
"model": { "shape": "sofa", "glb": "/models/sofa-andalous-3p.glb", "usdz": "/models/sofa-andalous-3p.usdz" }
```

- عند وجود `glb` يتحول العارض تلقائياً إلى `<model-viewer>` مع زر AR على الهواتف المدعومة.
- عند غيابه يُستخدم نموذج إجرائي (three.js) مبني من المقاسات الحقيقية في الكتالوج.
- تأكد أن وحدة النموذج بالمتر وأن مقاساته تطابق `dimensionsCm`.
