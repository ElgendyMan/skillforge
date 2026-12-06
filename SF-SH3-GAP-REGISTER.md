# SkillForge SF-SH3 Gap Register

آخر تحديث: 2026-12-06، بعد تنفيذ دفعة Production Readiness على الفرع `sf3-a`.

## منفذ مع دليل محلي أو CI

- حماية المسارات والصلاحيات على الخادم، بما فيها `/discover` ومسارات المرشح والشركة والمشرف.
- منع lifecycle غير الصحيح للمراقبة: لا يبدأ أو يسجل event بعد إغلاق أو انتهاء المحاولة، ولا تُزاد integrity flags بعد القرار.
- فرض accommodation `no_camera` المرتبط بالمحاولة عند بدء proctoring.
- retention destructive mode أصبح fail-closed: dry-run هو الافتراضي، والتنفيذ يحتاج `RETENTION_EXECUTION_ENABLED=true` وتطابق `RETENTION_POLICY_VERSION` مع `RETENTION_APPROVED_POLICY_VERSION`.
- إزالة expiration الافتراضي غير المعتمد لمدة 30 يومًا من رفع ملفات المرشحين.
- storage deletion provider يفرض HTTPS وhost allowlist وtimeout وredirect rejection وحدًا للاستجابة وأكواد أخطاء غير حساسة.
- DTO allowlists للـcatalog العام، company attempts، company review candidate data، وsupervisor attempts؛ لا تعود حقول `openId` و`loginMethod` و`lastSignedIn` و`avatarKey` من هذه المسارات.
- Outbox claims تستخدم fencing token فريدًا لكل claim عبر `lockedBy`، والتسليم مقيد بالـprocessing والـlease غير المنتهي، ودورة worker تستخدم `Promise.allSettled`.
- readiness يجري `SELECT 1` bounded على قاعدة البيانات، و`/metrics` لا يُعرض في production دون `METRICS_TOKEN` صالح.
- Dashboard: فتح مجموعة التنقل التي تحتوي المسار النشط تلقائيًا، clamp لقيمة sidebar المحفوظة، keyboard resize مع separator semantics، focus coverage أوسع، contrast semantic للنصوص الثانوية، وreduced-motion path.
- اختبارات contract جديدة لبوابة retention وتهيئة storage deletion provider.
- آخر تحقق لهذه الدفعة: `pnpm check`، Vitest: 69 passed و3 provider tests skipped، production build/chunk assertions، Playwright: 15/15، و`git diff --check`.

## منفذ لكن يحتاج مزودًا أو بيئة تشغيل حقيقية

- ClamAV: adapter وfail-closed وworkflow موجودة، لكن لا يوجد دليل EICAR فعلي من هذه البيئة.
- Runner: عقد HTTPS/token/timeout/schema موجود، لكن عزلًا عدائيًا حقيقيًا وتشغيل لغات داخل worker غير مثبت.
- Outbox والعمال والـretention: fencing محلي موجود، لكن lease recovery متعدد النسخ، crash-after-side-effect، renewal، alerting، وحذف object storage تحتاج تشغيلًا provider-backed.
- رفع الملفات: التحقق من magic bytes والحالة pending موجود، لكن تعويض orphan upload وreconciliation الدوري يحتاج object storage حقيقيًا واختبار transaction failure.
- readiness/metrics: الفحص والكبح المحليان موجودان، لكن cluster-wide metrics وalerts وworker restart evidence تحتاج staging متعددة النسخ.
- البريد Resend وATS وbackup/restore: لا تُعلن مكتملة دون credentials، domain/tenant فعلي، واختبار قبول مستقل.

## غير منفذ أو يحتاج قرارًا خارجيًا

- إضافة schema/migration كاملة لـleaseOwner/leaseToken/leaseExpiresAt في retention، وإجراء reconciliation/tombstones للتخزين.
- اعتماد مدد الاحتفاظ النهائية وموافقة Legal/Product/Security عليها، ثم تشغيل destructive retention بعد policy version موقعة.
- إثبات Runner isolation بتقرير adversarial مستقل يشمل no-egress وresource limits وprocess cleanup وimage digest.
- إثبات backup/restore وRTO/RPO وobject versioning في بيئة حقيقية.
- ingress/WAF/IP abuse controls وsecret manager وprivate network policy خارج نطاق sandbox المحلي.
- مراجعة مستقلة ثانية مطلوبة لمسارات الأمن؛ CODEOWNERS الحالي ما زال يحتاج reviewer مستقلًا عن صاحب التغيير.
- حل تفاصيل Dependabot alerts التي أعاد API لها `403`; لا يجوز تخمين الحزم أو اعتبارها محلولة.

## Release gate

لا يُستخدم المشروع لاستقبال بيانات توظيف حقيقية قبل تنفيذ اختبارات المزود الفعلية، مراجعة RBAC مستقلة، اعتماد retention/legal hold، وإثبات عزل runner وحذف التخزين والنسخ الاحتياطي. نجاح اختبارات adapter أو build وحده ليس دليل production readiness.
