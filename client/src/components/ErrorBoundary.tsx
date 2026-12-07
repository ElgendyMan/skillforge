import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    // Keep technical details in the browser console for operators, never on
    // the user-facing recovery screen.
    console.error("SkillForge UI error", error);
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="grid min-h-screen place-items-center bg-[#07101f] p-8 text-center"
          dir="rtl"
        >
          <div className="glass-panel max-w-xl p-8">
            <AlertTriangle size={44} className="mx-auto text-amber-200" />
            <h1 className="mt-5 text-2xl font-semibold text-white">
              حصلت مشكلة غير متوقعة
            </h1>
            <p className="mt-3 text-sm leading-7 text-slate-400">
              الصفحة ماقدرتش تكمل. جرّب إعادة التحميل؛ لو المشكلة استمرت، ارجع
              للوحة التحكم وتأكد إنك مسجل دخول.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                onClick={() => window.location.reload()}
                className="flex items-center gap-2 rounded-xl bg-teal-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-teal-200"
              >
                <RotateCcw size={16} />
                إعادة تحميل الصفحة
              </button>
              <a
                href="/"
                className="rounded-xl border border-white/10 bg-white/[.03] px-4 py-2 text-sm font-semibold text-slate-300 hover:bg-white/10"
              >
                الصفحة الرئيسية
              </a>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
