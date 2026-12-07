import PortalShell from "@/components/PortalShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { FileWarning, ShieldAlert, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useRoute } from "wouter";
import { Blank, CompanyTestCreator, PageHeader } from "./Platform";

const appealStatusLabels: Record<string, string> = {
  open: "مفتوح",
  in_review: "قيد المراجعة",
  resolved: "تم الحل",
  withdrawn: "مسحب",
};

const securityStatusLabels: Record<string, string> = {
  pending: "بانتظار الفحص",
  available: "متاح",
  quarantined: "محجور",
  rejected: "مرفوض",
};

const securityStatusStyles: Record<string, string> = {
  pending: "border-amber-300/20 bg-amber-400/10 text-amber-200",
  available: "border-emerald-300/20 bg-emerald-400/10 text-emerald-300",
  quarantined: "border-rose-300/20 bg-rose-400/10 text-rose-300",
  rejected: "border-slate-300/20 bg-slate-400/10 text-slate-300",
};

export function SupervisorAppeals() {
  const appeals = trpc.supervisor.appeals.list.useQuery();
  const resolve = trpc.supervisor.appeals.resolve.useMutation({
    onSuccess: () => {
      toast.success("تم تحديث طلب المراجعة.");
      appeals.refetch();
      setSelectedId(null);
    },
    onError: error => toast.error(error.message),
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [status, setStatus] = useState<"in_review" | "resolved" | "withdrawn">(
    "in_review"
  );
  const [resolution, setResolution] = useState("");
  const selected = appeals.data?.find(row => row.appeal.id === selectedId);
  return (
    <PortalShell role="supervisor">
      <div className="page-wrap">
        <PageHeader
          eyebrow="Supervisor appeals"
          title="طلبات المراجعة والاعتراضات."
          text="راجع الطلبات المفتوحة بعد القرار النهائي، وسجّل قرارًا مكتوبًا. الاعتراض لا يغيّر القرار تلقائيًا."
        />
        {appeals.error ? (
          <div className="glass-panel p-8 text-center">
            <h2 className="text-xl font-semibold text-white">
              تعذر تحميل الطلبات
            </h2>
            <p className="mt-3 text-sm leading-7 text-slate-400">
              حصلت مشكلة مؤقتة في الاتصال. جرّب إعادة التحميل مرة أخرى.
            </p>
            <Button
              onClick={() => appeals.refetch()}
              className="mt-6 bg-teal-300 text-slate-950"
            >
              إعادة المحاولة
            </Button>
          </div>
        ) : appeals.data?.length ? (
          <div className="glass-panel overflow-hidden">
            <div className="overflow-auto">
              <table className="w-full min-w-[820px] text-right text-sm">
                <thead className="border-b soft-divider bg-white/[.02] text-xs text-slate-500">
                  <tr>
                    <th className="px-5 py-4">المرشح</th>
                    <th className="px-5 py-4">الاختبار</th>
                    <th className="px-5 py-4">الشركة</th>
                    <th className="px-5 py-4">الحالة</th>
                    <th className="px-5 py-4">التاريخ</th>
                    <th className="px-5 py-4"></th>
                  </tr>
                </thead>
                <tbody className="divide-y soft-divider">
                  {appeals.data.map(row => (
                    <tr key={row.appeal.id} className="hover:bg-white/[.02]">
                      <td className="px-5 py-4 text-white">
                        {row.candidate.name ?? "مرشح"}
                      </td>
                      <td className="px-5 py-4 text-slate-300">
                        {row.test.title}
                      </td>
                      <td className="px-5 py-4 text-slate-400">
                        {row.company.name}
                      </td>
                      <td className="px-5 py-4">
                        <Badge
                          variant="outline"
                          className="border-white/10 text-slate-300"
                        >
                          {appealStatusLabels[row.appeal.status] ??
                            row.appeal.status}
                        </Badge>
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-500">
                        {new Date(row.appeal.createdAt).toLocaleDateString(
                          "ar-EG"
                        )}
                      </td>
                      <td className="px-5 py-4">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            !["open", "in_review"].includes(
                              row.appeal.status
                            )
                          }
                          onClick={() => {
                            setSelectedId(row.appeal.id);
                            setResolution(row.appeal.resolution ?? "");
                            setStatus(
                              row.appeal.status === "in_review"
                                ? "resolved"
                                : "in_review"
                            );
                          }}
                          className="border-white/10 bg-white/[.02] text-slate-300 hover:bg-white/10 hover:text-white"
                        >
                          مراجعة
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <Blank
            title="لا توجد طلبات مراجعة"
            text="تظهر هنا الاعتراضات بعد صدور قرار نهائي من الشركة."
          />
        )}
        <Dialog open={Boolean(selected)} onOpenChange={() => setSelectedId(null)}>
          <DialogContent
            className="border-white/10 bg-[#0b1729] text-white"
            dir="rtl"
          >
            <DialogHeader>
              <DialogTitle>مراجعة طلب الاعتراض</DialogTitle>
              <DialogDescription className="leading-7 text-slate-400">
                {selected
                  ? `${selected.candidate.name ?? "مرشح"} — ${selected.test.title}`
                  : ""}
              </DialogDescription>
            </DialogHeader>
            {selected && (
              <div className="grid gap-4">
                <div className="rounded-xl border border-white/8 bg-white/[.02] p-3 text-sm leading-7 text-slate-300">
                  {selected.appeal.reason}
                </div>
                <Select
                  value={status}
                  onValueChange={value =>
                    setStatus(value as typeof status)
                  }
                >
                  <SelectTrigger className="border-white/10 bg-white/[.03] text-slate-300">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in_review">قيد المراجعة</SelectItem>
                    <SelectItem value="resolved">تم الحل</SelectItem>
                    <SelectItem value="withdrawn">إغلاق الطلب</SelectItem>
                  </SelectContent>
                </Select>
                <Textarea
                  value={resolution}
                  onChange={event => setResolution(event.target.value)}
                  rows={4}
                  placeholder="اكتب سبب القرار أو خطوة المتابعة (10 أحرف على الأقل للحل)..."
                  className="border-white/10 bg-white/[.03] text-white"
                />
              </div>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setSelectedId(null)}
                className="border-white/10 bg-white/[.02] text-slate-300"
              >
                إلغاء
              </Button>
              <Button
                onClick={() =>
                  selectedId &&
                  resolve.mutate({
                    appealId: selectedId,
                    status,
                    resolution: resolution.trim() || null,
                  })
                }
                disabled={
                  resolve.isPending ||
                  (status === "resolved" && resolution.trim().length < 10)
                }
                className="bg-teal-300 text-slate-950 hover:bg-teal-200"
              >
                {resolve.isPending ? "جاري الحفظ..." : "حفظ القرار"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </PortalShell>
  );
}

export function SupervisorFiles() {
  const files = trpc.files.supervisorList.useQuery();
  const reviewSecurity = trpc.files.reviewSecurity.useMutation({
    onSuccess: () => {
      toast.success("تم تحديث حالة الملف.");
      files.refetch();
      setSelectedId(null);
    },
    onError: error => toast.error(error.message),
  });
  const rescan = trpc.files.rescan.useMutation({
    onSuccess: () => {
      toast.success("تمت جدولة إعادة فحص الملف.");
      files.refetch();
    },
    onError: error => toast.error(error.message),
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const selected = files.data?.find(row => row.asset.id === selectedId);
  return (
    <PortalShell role="supervisor">
      <div className="page-wrap">
        <PageHeader
          eyebrow="Supervisor files"
          title="طابور فحص الملفات."
          text="الملفات المرفوعة تبدأ بانتظار الفحص. لا تُتاح للمراجعة قبل نتيجة نظيفة أو إفراج إشرافي موثّق."
        />
        {files.error ? (
          <div className="glass-panel p-8 text-center">
            <h2 className="text-xl font-semibold text-white">
              تعذر تحميل الملفات
            </h2>
            <p className="mt-3 text-sm leading-7 text-slate-400">
              حصلت مشكلة مؤقتة في الاتصال. جرّب إعادة التحميل مرة أخرى.
            </p>
            <Button
              onClick={() => files.refetch()}
              className="mt-6 bg-teal-300 text-slate-950"
            >
              إعادة المحاولة
            </Button>
          </div>
        ) : files.data?.length ? (
          <div className="glass-panel overflow-hidden">
            <div className="overflow-auto">
              <table className="w-full min-w-[900px] text-right text-sm">
                <thead className="border-b soft-divider bg-white/[.02] text-xs text-slate-500">
                  <tr>
                    <th className="px-5 py-4">الملف</th>
                    <th className="px-5 py-4">المالك</th>
                    <th className="px-5 py-4">الشركة</th>
                    <th className="px-5 py-4">الحالة</th>
                    <th className="px-5 py-4">الفاحص</th>
                    <th className="px-5 py-4"></th>
                  </tr>
                </thead>
                <tbody className="divide-y soft-divider">
                  {files.data.map(row => (
                    <tr key={row.asset.id} className="hover:bg-white/[.02]">
                      <td className="px-5 py-4">
                        <p className="max-w-[240px] truncate text-white">
                          {row.asset.originalName}
                        </p>
                        <p className="text-xs text-slate-500">
                          {row.asset.mimeType} ·{" "}
                          {Math.round(row.asset.byteSize / 1024)} KB
                        </p>
                      </td>
                      <td className="px-5 py-4 text-slate-300">
                        {row.owner?.name ?? "مرشح"}
                      </td>
                      <td className="px-5 py-4 text-slate-400">
                        {row.company?.name ?? "بدون شركة"}
                      </td>
                      <td className="px-5 py-4">
                        <Badge
                          variant="outline"
                          className={
                            securityStatusStyles[row.asset.securityStatus] ??
                            "border-white/10 text-slate-400"
                          }
                        >
                          {securityStatusLabels[
                            row.asset.securityStatus
                          ] ?? row.asset.securityStatus}
                        </Badge>
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-500">
                        {row.asset.scannerVerdict ??
                          row.asset.scannerErrorCode ??
                          "لم يُفحص بعد"}
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              row.asset.securityStatus === "available" ||
                              reviewSecurity.isPending
                            }
                            onClick={() => {
                              setSelectedId(row.asset.id);
                              setReason("");
                            }}
                            className="border-white/10 bg-white/[.02] text-teal-200 hover:bg-white/10"
                          >
                            إفراج
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              row.asset.securityStatus === "quarantined" ||
                              reviewSecurity.isPending
                            }
                            onClick={() =>
                              reviewSecurity.mutate({
                                assetId: row.asset.id,
                                status: "quarantined",
                              })
                            }
                            className="border-rose-300/20 bg-rose-300/[.04] text-rose-200"
                          >
                            حجر
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              row.asset.securityStatus === "available" ||
                              rescan.isPending
                            }
                            onClick={() => rescan.mutate({ assetId: row.asset.id })}
                            className="border-white/10 bg-white/[.02] text-slate-300 hover:bg-white/10"
                          >
                            إعادة فحص
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <Blank
            title="لا توجد ملفات بانتظار الفحص"
            text="تظهر هنا الملفات المرفوعة من المرشحين مع حالة الفحص."
          />
        )}
        <Dialog open={Boolean(selected)} onOpenChange={() => setSelectedId(null)}>
          <DialogContent
            className="border-white/10 bg-[#0b1729] text-white"
            dir="rtl"
          >
            <DialogHeader>
              <DialogTitle>الإفراج عن ملف</DialogTitle>
              <DialogDescription className="leading-7 text-slate-400">
                {selected
                  ? `${selected.asset.originalName} — ${selected.owner?.name ?? "مرشح"}`
                  : ""}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <div className="rounded-xl border border-amber-300/20 bg-amber-300/[.05] p-3 text-xs leading-6 text-amber-100">
                <FileWarning className="ml-1 inline h-3.5 w-3.5" />
                الإفراج يجعل الملف متاحًا للمراجعة. إذا لم يكن الفاحص مهيأً
                (أو كانت النتيجة غير نظيفة) يلزم سبب إشرافي واضح يُسجَّل في
                سجل التدقيق.
              </div>
              <Textarea
                value={reason}
                onChange={event => setReason(event.target.value)}
                rows={3}
                placeholder="سبب الإفراج (10 أحرف على الأقل عند غياب فحص نظيف)..."
                className="border-white/10 bg-white/[.03] text-white"
              />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setSelectedId(null)}
                className="border-white/10 bg-white/[.02] text-slate-300"
              >
                إلغاء
              </Button>
              <Button
                onClick={() =>
                  selectedId &&
                  reviewSecurity.mutate({
                    assetId: selectedId,
                    status: "available",
                    reason: reason.trim() || undefined,
                  })
                }
                disabled={reviewSecurity.isPending}
                className="bg-teal-300 text-slate-950 hover:bg-teal-200"
              >
                {reviewSecurity.isPending ? "جاري الإفراج..." : "تأكيد الإفراج"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </PortalShell>
  );
}

export function CompanyMembers() {
  const { user } = useAuth();
  const members = trpc.company.members.list.useQuery();
  const invite = trpc.company.members.invite.useMutation({
    onSuccess: () => {
      toast.success("تمت إضافة العضو كمراجع.");
      members.refetch();
      setEmail("");
    },
    onError: error => toast.error(error.message),
  });
  const updateRole = trpc.company.members.updateRole.useMutation({
    onSuccess: () => {
      toast.success("تم تحديث دور العضو.");
      members.refetch();
    },
    onError: error => toast.error(error.message),
  });
  const remove = trpc.company.members.remove.useMutation({
    onSuccess: () => {
      toast.success("تمت إزالة العضو.");
      members.refetch();
    },
    onError: error => toast.error(error.message),
  });
  const [email, setEmail] = useState("");
  return (
    <PortalShell role="company">
      <div className="page-wrap">
        <PageHeader
          eyebrow="Company members"
          title="فريق المراجعة."
          text="أضف مراجعين لحساب الشركة نفسه. كل مراجع يرى محاولات هذه الشركة فقط، ودوره لا يمنحه صلاحيات المشرف."
        />
        {members.error ? (
          <div className="glass-panel p-8 text-center">
            <h2 className="text-xl font-semibold text-white">
              تعذر تحميل الأعضاء
            </h2>
            <p className="mt-3 text-sm leading-7 text-slate-400">
              حصلت مشكلة مؤقتة في الاتصال. جرّب إعادة التحميل مرة أخرى.
            </p>
            <Button
              onClick={() => members.refetch()}
              className="mt-6 bg-teal-300 text-slate-950"
            >
              إعادة المحاولة
            </Button>
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
            <section className="glass-panel p-5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-teal-200" />
                <h2 className="font-semibold text-white">إضافة مراجع</h2>
              </div>
              <p className="mt-2 text-xs leading-6 text-slate-500">
                أدخل البريد الإلكتروني لحساب شركة موجود في SkillForge (وليس حساب
                مرشح). يُضاف كمراجع بدون صلاحية تعديل الاختبارات أو إدارة
                الأعضاء.
              </p>
              <Input
                value={email}
                onChange={event => setEmail(event.target.value)}
                placeholder="reviewer@company.com"
                type="email"
                className="mt-4 border-white/10 bg-white/[.03] text-white"
              />
              <Button
                onClick={() => invite.mutate({ email: email.trim() })}
                disabled={invite.isPending || !email.trim()}
                className="mt-3 w-full bg-teal-300 text-slate-950 hover:bg-teal-200"
              >
                {invite.isPending ? "جاري الإضافة..." : "إضافة العضو"}
              </Button>
              <div className="mt-5 rounded-xl border border-white/8 bg-white/[.02] p-3 text-xs leading-6 text-slate-500">
                <ShieldAlert className="ml-1 inline h-3.5 w-3.5 text-amber-200" />
                مالك الشركة الوحيد لا يمكن إزالته أو خفض دوره قبل نقل الملكية.
              </div>
            </section>
            <section className="glass-panel overflow-hidden">
              <div className="border-b soft-divider px-6 py-4">
                <h2 className="font-semibold text-white">أعضاء الشركة</h2>
              </div>
              <div className="divide-y soft-divider">
                {members.data?.map(row => (
                  <div
                    key={row.membership.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-6 py-4"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">
                        {row.user.name ?? "عضو"}
                        {row.user.id === user?.id && (
                          <span className="mr-2 text-xs text-teal-200">
                            (أنت)
                          </span>
                        )}
                      </p>
                      <p className="mt-1 truncate text-xs text-slate-500">
                        {row.user.email}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Select
                        value={row.membership.memberRole}
                        onValueChange={value =>
                          updateRole.mutate({
                            userId: row.user.id,
                            memberRole: value as "owner" | "reviewer",
                          })
                        }
                        disabled={
                          row.user.id === user?.id || updateRole.isPending
                        }
                      >
                        <SelectTrigger className="w-32 border-white/10 bg-white/[.03] text-xs text-slate-300">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="owner">مالك</SelectItem>
                          <SelectItem value="reviewer">مراجع</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          row.user.id === user?.id || remove.isPending
                        }
                        onClick={() => remove.mutate({ userId: row.user.id })}
                        className="border-rose-300/20 bg-rose-300/[.04] text-rose-200"
                      >
                        إزالة
                      </Button>
                    </div>
                  </div>
                ))}
                {!members.data?.length && (
                  <p className="px-6 py-8 text-center text-sm text-slate-500">
                    لا يوجد أعضاء بعد.
                  </p>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </PortalShell>
  );
}

export function CompanyTestEditor() {
  const [, params] = useRoute("/company/tests/:id/edit");
  return <CompanyTestCreator testId={Number(params?.id)} />;
}
