-- Ostowanti Multi-Tenant PostgreSQL / Supabase Schema with Row Level Security (RLS)
-- Every operational row is strictly isolated by station_id enforced by the DB engine itself.
-- NOTE: Never expose Supabase service_role key to browsers or mobile apps.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Stations (tenants)
CREATE TABLE IF NOT EXISTS public.stations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. User profiles linked to auth.users
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'station_admin', 'cashier')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (role = 'super_admin' AND station_id IS NULL) OR
    (role IN ('station_admin', 'cashier') AND station_id IS NOT NULL)
  )
);

-- Helper functions reading authenticated caller's context strictly from DB
CREATE OR REPLACE FUNCTION public.current_station_id()
RETURNS UUID LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT station_id FROM public.profiles WHERE id = auth.uid() AND is_active = true
$$;

CREATE OR REPLACE FUNCTION public.current_role()
RETURNS TEXT LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true
$$;

-- 3. Station prices
CREATE TABLE IF NOT EXISTS public.station_prices (
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  size_name TEXT NOT NULL,
  retail_price NUMERIC(12,2) NOT NULL CHECK (retail_price >= 0),
  wholesale_price NUMERIC(12,2) NOT NULL CHECK (wholesale_price >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (station_id, size_name)
);

-- 4. Merchants & custom merchant prices
CREATE TABLE IF NOT EXISTS public.merchants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (station_id, name)
);

CREATE TABLE IF NOT EXISTS public.merchant_prices (
  merchant_id UUID NOT NULL REFERENCES public.merchants(id) ON DELETE CASCADE,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  size_name TEXT NOT NULL,
  price NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (merchant_id, size_name)
);

-- 5. Sales, sale_items, payments, expenses, tank_readings
CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  invoice_no INTEGER NOT NULL,
  sale_type TEXT NOT NULL CHECK (sale_type IN ('مفرق', 'تاجر')),
  merchant_id UUID REFERENCES public.merchants(id) ON DELETE RESTRICT,
  merchant_name TEXT,
  total NUMERIC(12,2) NOT NULL CHECK (total >= 0),
  cash_paid NUMERIC(12,2) NOT NULL CHECK (cash_paid >= 0),
  visa_paid NUMERIC(12,2) NOT NULL CHECK (visa_paid >= 0),
  paid_now NUMERIC(12,2) NOT NULL CHECK (paid_now >= 0),
  day DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (station_id, invoice_no)
);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  size_name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(12,2) NOT NULL CHECK (line_total >= 0)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  merchant_id UUID NOT NULL REFERENCES public.merchants(id) ON DELETE RESTRICT,
  cash_amount NUMERIC(12,2) NOT NULL CHECK (cash_amount >= 0),
  visa_amount NUMERIC(12,2) NOT NULL CHECK (visa_amount >= 0),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  day DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('نقد', 'فيزا')),
  day DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tank_readings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  day DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Immutable append-only audit logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id BIGSERIAL PRIMARY KEY,
  station_id UUID,
  user_id UUID,
  action TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lock down ALL tables with Row Level Security
ALTER TABLE public.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.station_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.merchant_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tank_readings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Policies: Stations
CREATE POLICY stations_select ON public.stations FOR SELECT USING (
  public.current_role() = 'super_admin' OR id = public.current_station_id()
);
CREATE POLICY stations_super_manage ON public.stations FOR ALL USING (
  public.current_role() = 'super_admin'
) WITH CHECK (public.current_role() = 'super_admin');

-- Policies: Profiles
CREATE POLICY profiles_select ON public.profiles FOR SELECT USING (
  id = auth.uid()
  OR public.current_role() = 'super_admin'
  OR (public.current_role() = 'station_admin' AND station_id = public.current_station_id())
);
CREATE POLICY profiles_admin_update ON public.profiles FOR UPDATE USING (
  public.current_role() = 'super_admin'
  OR (public.current_role() = 'station_admin' AND station_id = public.current_station_id() AND role <> 'super_admin')
) WITH CHECK (
  public.current_role() = 'super_admin'
  OR (station_id = public.current_station_id() AND role IN ('station_admin', 'cashier'))
);

-- Policies: Prices (read by station members, write only by station_admin)
CREATE POLICY prices_select ON public.station_prices FOR SELECT USING (station_id = public.current_station_id());
CREATE POLICY prices_admin_write ON public.station_prices FOR ALL USING (
  station_id = public.current_station_id() AND public.current_role() = 'station_admin'
) WITH CHECK (
  station_id = public.current_station_id() AND public.current_role() = 'station_admin'
);

-- Policies: Merchants & merchant_prices
CREATE POLICY merchants_select ON public.merchants FOR SELECT USING (station_id = public.current_station_id());
CREATE POLICY merchants_insert ON public.merchants FOR INSERT WITH CHECK (station_id = public.current_station_id());
CREATE POLICY merchants_admin_del ON public.merchants FOR DELETE USING (
  station_id = public.current_station_id() AND public.current_role() = 'station_admin'
);

CREATE POLICY merchant_prices_select ON public.merchant_prices FOR SELECT USING (station_id = public.current_station_id());
CREATE POLICY merchant_prices_admin_write ON public.merchant_prices FOR ALL USING (
  station_id = public.current_station_id() AND public.current_role() = 'station_admin'
) WITH CHECK (
  station_id = public.current_station_id() AND public.current_role() = 'station_admin'
);

-- Policies: Operational tables (read/insert within station; delete only by station_admin)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['sales', 'sale_items', 'payments', 'expenses', 'tank_readings'] LOOP
    EXECUTE format('CREATE POLICY %I_select ON public.%I FOR SELECT USING (station_id = public.current_station_id())', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_insert ON public.%I FOR INSERT WITH CHECK (station_id = public.current_station_id())', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_admin_del ON public.%I FOR DELETE USING (station_id = public.current_station_id() AND public.current_role() = ''station_admin'')', tbl, tbl);
  END LOOP;
END $$;

-- Policies: Audit logs (append-only; NO UPDATE / DELETE allowed for anyone)
CREATE POLICY audit_select ON public.audit_logs FOR SELECT USING (
  public.current_role() = 'super_admin'
  OR (public.current_role() = 'station_admin' AND station_id = public.current_station_id())
);
CREATE POLICY audit_insert ON public.audit_logs FOR INSERT WITH CHECK (true);
REVOKE UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;

-- Revoke all access from unauthenticated anon role
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
