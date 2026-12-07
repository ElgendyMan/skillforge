import { expect, test } from "@playwright/test";

const roles = [
  { role: "candidate", home: "/candidate", pages: ["/candidate/status", "/candidate/notifications", "/candidate/profile"], label: "مساحة المرشح", nav: "اكتشف الاختبارات", navPath: "/discover" },
  { role: "company", home: "/company", pages: ["/company/attempts", "/company/compare", "/company/tests", "/company/notifications", "/company/profile"], label: "مساحة الشركة", nav: "المحاولات", navPath: "/company/attempts" },
  { role: "supervisor", home: "/supervisor", pages: ["/supervisor/attempts"], label: "مركز الإشراف", nav: "سجل المحاولات", navPath: "/supervisor/attempts" },
] as const;

test.describe("seeded role workspaces", () => {
  for (const fixture of roles) {
    test(`${fixture.role} loads seeded workspace pages and navigation`, async ({ browser }) => {
      const context = await browser.newContext({ extraHTTPHeaders: { "x-skillforge-mock-role": fixture.role }, viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.goto(fixture.home);
      await expect(page.getByText(fixture.label, { exact: true })).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Error 1:");
      await expect(page.locator("body")).not.toContainText("Database is unavailable");

      for (const path of fixture.pages) {
        await page.goto(path);
        await expect(page.locator("body")).not.toContainText("Error 1:");
        await expect(page.locator("body")).not.toContainText("Database is unavailable");
      }

      await page.goto(fixture.home);
      const navButton = page.getByRole("button", { name: fixture.nav }).first();
      await expect(navButton).toBeVisible();
      await navButton.click();
      await expect(page).toHaveURL(new RegExp(`${fixture.navPath}$`));

      if (fixture.role === "candidate") {
        // The seeded candidate already has attempts on some tests. A completed
        // attempt now opens a terminal screen (correct production behavior), so
        // walk the catalog from the newest entry until a fresh/open attempt
        // opens the actual runner.
        let openedRunner = false;
        const startButtons = page.getByRole("button", { name: /^ابدأ$/ });
        await expect(startButtons.first()).toBeVisible();
        const startCount = await startButtons.count();
        for (let index = startCount - 1; index >= 0; index -= 1) {
          await page.goto("/discover");
          await expect(page.getByRole("button", { name: /^ابدأ$/ }).first()).toBeVisible();
          await page.getByRole("button", { name: /^ابدأ$/ }).nth(index).click();
          await expect(page.getByRole("heading", { name: "قبل ما تبدأ الاختبار" })).toBeVisible();
          await expect(page.getByText("القرار النهائي بشري وليس قرارًا آليًا")).toBeVisible();
          await expect(page.getByText(/بعد قرار نهائي بالقبول أو الرفض تقدر تفتح اعتراضًا/)).toBeVisible();
          await expect(page.getByText("عندك تسهيل بدون كاميرا معتمد؛ مش هنطلب موافقة كاميرا لهذه المحاولة.")).toBeVisible();
          await expect(page.getByText(/الإشارات سياق للمراجع وليست ضمانًا ضد الغش/)).toBeVisible();
          await page.getByRole("button", { name: "موافق وابدأ" }).click();
          await expect(page).toHaveURL(/\/attempt\/\d+$/);
          const terminal = page.getByText(/تم تسليم المحاولة|انتهت صلاحية المحاولة/);
          if (await terminal.isVisible().catch(() => false)) continue;
          openedRunner = true;
          break;
        }
        expect(openedRunner).toBe(true);
        await expect(page.getByText(/تشغيل الكود خدمة تعتمد على مزود التنفيذ/)).toBeVisible();
        await expect(page.getByRole("button", { name: "المراقبة" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "مشكلة تقنية" })).toBeVisible();
        await page.getByRole("button", { name: "مشكلة تقنية" }).click();
        await expect(page.getByRole("heading", { name: "إبلاغ عن مشكلة تقنية" })).toBeVisible();
        await page.getByPlaceholder("مثال: الاتصال انقطع أثناء حفظ الإجابة...").fill("انقطع الاتصال أثناء حفظ الإجابة وأحتاج إيقاف المحاولة للمراجعة.");
        await page.getByRole("button", { name: "إرسال البلاغ" }).click();
        await expect(page.getByText("اتسجلت المشكلة التقنية؛ المحاولة اتوقفت مؤقتًا للمراجعة.")).toBeVisible();
        await page.goto("/candidate/status");
        await page.getByRole("button", { name: "فتح طلب مراجعة" }).click();
        await expect(page.getByRole("heading", { name: "فتح طلب مراجعة" })).toBeVisible();
        await page.getByRole("combobox").click();
        await page.getByRole("option").first().click();
        await page.getByPlaceholder("اكتب سبب طلب المراجعة...").fill("أطلب مراجعة بشرية للقرار بسبب معلومات إضافية مرتبطة بإجابتي.");
        await page.getByRole("button", { name: "إرسال الطلب" }).click();
        await expect(page.getByText("تم إرسال طلب المراجعة.")).toBeVisible();
        await page.getByRole("button", { name: "طلب تسهيل" }).click();
        await expect(page.getByRole("heading", { name: "طلب تسهيل" })).toBeVisible();
        await page.getByRole("button", { name: "إلغاء" }).last().click();
      }

      if (fixture.role === "company") {
        await page.goto("/company");
        await page.getByRole("button", { name: "اختبار جديد" }).first().click();
        await expect(page).toHaveURL(/\/company\/create-test$/);
      }

      if (fixture.role === "supervisor") {
        await page.goto("/supervisor");
        await page.getByRole("button", { name: "سجل المحاولات" }).first().click();
        await expect(page).toHaveURL(/\/supervisor\/attempts$/);
      }

      if (fixture.role === "candidate") {
        const candidateSecondary = [["التنبيهات", "/candidate/notifications"], ["ملفاتي المؤمنة", "/candidate/files"], ["ملفي المهني", "/candidate/profile"]] as const;
        for (const [label, path] of candidateSecondary) {
          await page.goto("/candidate");
          await page.getByRole("button", { name: "الحساب والإعدادات" }).click();
          await page.getByRole("button", { name: label }).click();
          await expect(page).toHaveURL(new RegExp(`${path}$`));
          await expect(page.locator("body")).not.toContainText("Error 1:");
        }
      }

      if (fixture.role === "company") {
        const companySecondary = [["اختباراتنا", "/company/tests"], ["ملف الشركة", "/company/profile"], ["التنبيهات", "/company/notifications"], ["ملفات المراجعة", "/company/files"]] as const;
        for (const [label, path] of companySecondary) {
          await page.goto("/company");
          await page.getByRole("button", { name: "إدارة الشركة" }).click();
          await page.getByRole("button", { name: label }).click();
          await expect(page).toHaveURL(new RegExp(`${path}$`));
          await expect(page.locator("body")).not.toContainText("Error 1:");
        }
      }

      await page.goto(fixture.home);
      await page.getByText(/mock\./).first().click();
      await expect(page.getByRole("menuitem", { name: "تسجيل الخروج" })).toBeVisible();
      await page.getByRole("menuitem", { name: "تسجيل الخروج" }).click();
      await context.close();
      const loggedOutContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const loggedOutPage = await loggedOutContext.newPage();
      await loggedOutPage.goto(fixture.home);
      await expect(loggedOutPage.getByText("سجّل دخولك عشان تكمل", { exact: true })).toBeVisible();
      await loggedOutContext.close();
    });
  }
});
