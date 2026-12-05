# SkillForge SF-SH3 Gap Register

آخر تحديث: 2026-12-05، commit `b254eb3` وما بعده على الفرع `sf3-a`.

## منفذ مع دليل محلي أو CI

- حماية المسارات والصلاحيات على الخادم، بما فيها `/discover` ومسارات المرشح والشركة والمشرف.
- منع lifecycle غير الصحيح للمراقبة: لا يبدأ أو يسجل event بعد إغلاق المحاولة، ولا تُزاد integrity flags بعد القرار.
- فرض accommodation `no_camera` المرتبط بالمحاولة عند بدء proctoring.
- منع race أساسي في retention بإعادة فحص `legalHold` وحالة `processing` قبل وبعد حذف التخزين.
- تثبيت GitHub Actions على commit SHAs.
- TypeScript، Vitest: 62 نجاحًا و3 اختبارات ClamAV حقيقية متجاوزة لغياب Docker.

## منفذ لكن يحتاج مزودًا أو بيئة تشغيل حقيقية

- ClamAV: adapter وfail-closed وworkflow موجودة، لكن لا يوجد دليل EICAR فعلي من هذه البيئة.
- Runner: عقد HTTPS/token/timeout/schema موجود، لكن عزلًا عدائيًا حقيقيًا وتشغيل لغات داخل worker غير مثبت.
- Outbox والعمال وrate limiting والـretention: الكود والاختبارات موجودة، لكن lease renewal، تعدد النسخ، alerting، وحذف object storage تحتاج تشغيلًا provider-backed.
- رفع التسجيلات: الواجهة تنتظر الرفع قبل submit، لكن نجاح lifecycle الكامل يعتمد على object storage ومزود التسجيل.
- البريد Resend وATS وbackup/restore: لا تُعلن مكتملة دون credentials، domain/tenant فعلي، واختبار قبول مستقل.

## غير منفذ أو يحتاج قرارًا خارجيًا

- اعتماد مدد الاحتفاظ النهائية وموافقة Legal/Product/Security عليها.
- إثبات backup/restore وRTO/RPO في بيئة حقيقية.
- مراجعة مستقلة ثانية مطلوبة لمسارات الأمن؛ CODEOWNERS الحالي ما زال يعتمد على مالك المستودع وحده.
- حل تفاصيل Dependabot alerts التي أعاد API لها `403`; لا يجوز تخمين الحزم أو اعتبارها محلولة.

## Release gate

لا يُستخدم المشروع لاستقبال بيانات توظيف حقيقية قبل تنفيذ اختبارات المزود الفعلية، مراجعة RBAC مستقلة، اعتماد retention/legal hold، وإثبات عزل runner وحذف التخزين والنسخ الاحتياطي. نجاح اختبارات adapter أو build وحده ليس دليل production readiness.
