import { Navigate, Outlet, Route, Routes, useSearchParams } from "react-router-dom";
import { Layout } from "./components/Layout";
import { BookingPage } from "./pages/BookingPage";
import { DraftsPage } from "./pages/DraftsPage";
import { HomePage } from "./pages/HomePage";
import { InfoPage, LegalPage, LoginPage, TrackPage } from "./pages/SecondaryPages";
import { CustomerDraftsPage, CustomerLayout, CustomerOverviewPage, CustomerQuotesPage, CustomerRequestDetail, CustomerRequestsPage } from "./pages/CustomerArea";
import { CustomerAddressesPage, CustomerProfilePage } from "./pages/CustomerSettings";
import { CustomerOrderDetail, CustomerOrders } from "./pages/CustomerOrders";
import { useCustomerSession } from "./lib/customer-session";

function PublicBooking() {
  const session = useCustomerSession();
  const [params] = useSearchParams();
  if (session.status === "signed-in" && !params.has("draft")) return <Navigate to="/account/new" replace />;
  return <BookingPage />;
}
function PublicDrafts() {
  return useCustomerSession().status === "signed-in" ? <Navigate to="/account/drafts" replace /> : <DraftsPage />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/account" element={<CustomerLayout />}>
        <Route index element={<CustomerOverviewPage />} />
        <Route path="new" element={<BookingPage account />} />
        <Route path="drafts" element={<CustomerDraftsPage />} />
        <Route path="quotes" element={<CustomerQuotesPage />} />
        <Route path="requests" element={<CustomerRequestsPage />} />
        <Route path="requests/:id" element={<CustomerRequestDetail />} />
        <Route path="orders" element={<CustomerOrders />} />
        <Route path="orders/:id" element={<CustomerOrderDetail />} />
        <Route path="addresses" element={<CustomerAddressesPage />} />
        <Route path="profile" element={<CustomerProfilePage />} />
        <Route path="*" element={<Navigate to="/account" replace />} />
      </Route>
      <Route element={<Layout><Outlet /></Layout>}>
        <Route path="/" element={<HomePage />} />
        <Route path="/book" element={<PublicBooking />} />
        <Route path="/drafts" element={<PublicDrafts />} />
        <Route path="/personal" element={<InfoPage kind="personal" />} />
        <Route path="/business" element={<InfoPage kind="business" />} />
        <Route path="/partners" element={<InfoPage kind="partners" />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/help" element={<InfoPage kind="help" />} />
        <Route path="/legal/:document" element={<LegalPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
