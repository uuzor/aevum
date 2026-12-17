import { BalanceCard } from "@/components/pay/BalanceCard";
import { ConnectPrompt } from "@/components/pay/ConnectPrompt";
import { RecentActivity } from "@/components/pay/RecentActivity";

export const metadata = { title: "Home" };

export default function DashboardPage() {
  return (
    <div className="pay-grid">
      <div className="pay-col">
        <BalanceCard />
      </div>

      <div className="pay-col">
        <RecentActivity />
        <ConnectPrompt />
      </div>
    </div>
  );
}
