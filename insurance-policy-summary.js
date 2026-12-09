(() => {
    const PROTECTION_SUBTYPES = ['醫療險', '重大疾病險', '癌症險', '意外險', '失能/長照險', '健康'];
    const LIFE_SUBTYPES = ['定期壽險', '終身壽險', '年金險', '儲蓄險', '投資型壽險', '萬能壽險', '人壽/累積財富', '投資/投資相連'];
    const INVESTMENT_SUBTYPES = ['投資型壽險', '投資/投資相連'];

    const BASIS_TEXT = {
        cash_guaranteed: ['保證現金價值', 'Guaranteed cash value', '保証現金価値'],
        cash_non_guaranteed: ['非保證現金價值', 'Non-guaranteed cash value', '非保証現金価値'],
        cash_both: ['保證現金價值＋非保證現金價值', 'Guaranteed + non-guaranteed cash value', '保証現金価値＋非保証現金価値'],
        fund_market: ['基金市值', 'Fund market value', 'ファンド時価'],
        policy_value: ['保單價值', 'Policy value', '保険価値'],
        unfilled: ['未填', 'Not filled', '未入力'],
        excluded: ['不計入總資產', 'Excluded from total assets', '総資産に含めない']
    };

    const parseDateKeySafe = (value) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
        const [year, month, day] = String(value).split('-').map(Number);
        const parsed = new Date(year, month - 1, day);
        if (parsed.getFullYear() !== year || parsed.getMonth() !== (month - 1) || parsed.getDate() !== day) return null;
        return parsed;
    };

    const toDateKeySafe = (date) => {
        const pad2 = (value) => String(value).padStart(2, '0');
        return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    };

    const parsePositiveAmount = (value) => {
        const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };

    const nearlyEqual = (left, right) => Math.abs(Number(left) - Number(right)) <= Math.max(0.05, Math.abs(Number(right) || 0) * 1e-6);

    const sumInsuranceFundMarketValue = (rawValue) => String(rawValue || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .reduce((sum, line) => {
            const parts = line.split(/\||｜/).map(part => part.trim());
            const balance = parsePositiveAmount(parts[4]);
            const units = parsePositiveAmount(parts[5]);
            const unitPrice = parsePositiveAmount(parts[6]);
            if (balance > 0) return sum + balance;
            if (units > 0 && unitPrice > 0) return sum + (units * unitPrice);
            return sum;
        }, 0);

    const resolveInsuranceInclusion = (asset) => {
        const flag = asset?.insuranceIncludeInTotalAssets;
        const explicit = flag === 'yes' || flag === 'no';
        const kind = PROTECTION_SUBTYPES.includes(asset?.subtype)
            ? 'protection'
            : (LIFE_SUBTYPES.includes(asset?.subtype) ? 'life' : 'other');
        const defaultIncluded = kind === 'life';
        return {
            included: explicit ? flag === 'yes' : defaultIncluded,
            explicit,
            storedFlag: explicit ? flag : '',
            defaultIncluded,
            kind
        };
    };

    // 計入金額只認現金價值、基金市值或保單價值。已繳保費和保額永不作為代替。
    // 退保價值在資料模型沒有獨立欄位。
    const resolveInsuranceValueBasis = (asset) => {
        const guaranteedCashValue = parsePositiveAmount(asset?.insuranceGuaranteedCashValue);
        const nonGuaranteedCashValue = parsePositiveAmount(asset?.insuranceNonGuaranteedCashValue);
        const cashValueFilled = guaranteedCashValue > 0 || nonGuaranteedCashValue > 0;
        const cashValueAmount = guaranteedCashValue + nonGuaranteedCashValue;
        const policyValue = parsePositiveAmount(asset?.insurancePolicyValue);
        const fundMarket = sumInsuranceFundMarketValue(asset?.insuranceInvestmentFundItems);
        const investAccumulation = parsePositiveAmount(asset?.insuranceInvestmentDistributionAccumulationBalance);
        const fundMarketWithAccumulation = fundMarket > 0 ? fundMarket + investAccumulation : 0;
        const isInvestment = INVESTMENT_SUBTYPES.includes(asset?.subtype);
        const coverageAmount = parsePositiveAmount(asset?.insuranceCoverageAmount);
        const lifeAccumulation = asset?.insuranceDistributionMode === 'accumulate'
            ? parsePositiveAmount(asset?.insuranceAccumulationBalance)
            : 0;

        let basisKey = 'unfilled';
        let amount = 0;
        let filled = false;

        if (cashValueFilled) {
            filled = true;
            amount = cashValueAmount;
            if (guaranteedCashValue > 0 && nonGuaranteedCashValue > 0) basisKey = 'cash_both';
            else if (guaranteedCashValue > 0) basisKey = 'cash_guaranteed';
            else basisKey = 'cash_non_guaranteed';
        } else if (isInvestment && policyValue > 0 && fundMarketWithAccumulation > 0 && nearlyEqual(policyValue, fundMarketWithAccumulation)) {
            filled = true;
            amount = policyValue;
            basisKey = 'fund_market';
        } else if (policyValue > 0) {
            filled = true;
            amount = policyValue;
            basisKey = 'policy_value';
        } else if (isInvestment && fundMarketWithAccumulation > 0) {
            filled = true;
            amount = fundMarketWithAccumulation;
            basisKey = 'fund_market';
        }

        return {
            amount,
            filled,
            basisKey,
            guaranteedCashValue,
            nonGuaranteedCashValue,
            cashValueFilled,
            cashValueAmount: cashValueFilled ? cashValueAmount : 0,
            policyValue,
            policyValueFilled: policyValue > 0,
            fundMarketValue: fundMarketWithAccumulation,
            surrenderFilled: false,
            coverageAmount,
            coverageFilled: coverageAmount > 0,
            lifeAccumulation,
            investAccumulation
        };
    };

    const resolveDisplayedPremiumPaidCount = (source, now = new Date()) => {
        const storedRaw = Number(source?.premiumPaidCount || 0);
        const storedCount = Number.isFinite(storedRaw) ? storedRaw : 0;
        const frequency = source?.premiumFrequency;
        const isSingle = frequency === 'single';
        const isYearly = frequency === 'yearly';
        const termsPerYear = (isYearly || isSingle) ? 1 : 12;
        const yearsRaw = Number(source?.insurancePremiumPaymentYears || 0);
        const years = Number.isFinite(yearsRaw) && yearsRaw > 0 ? Math.floor(yearsRaw) : 0;
        const termCap = isSingle ? 1 : (years > 0 ? years * termsPerYear : 0);

        const startDate = parseDateKeySafe(source?.insuranceStartDate);
        let uncappedCount = storedCount;
        if (startDate) {
            const endDate = parseDateKeySafe(source?.insuranceEndDate || '');
            const upperBound = endDate && endDate.getTime() < now.getTime()
                ? new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate())
                : new Date(now.getFullYear(), now.getMonth(), now.getDate());
            if (upperBound.getTime() < startDate.getTime()) {
                uncappedCount = 0;
            } else if (isSingle) {
                uncappedCount = upperBound.getTime() >= startDate.getTime() ? 1 : 0;
            } else {
                const paymentDayRaw = Number(source?.insurancePaymentDay);
                const paymentDay = Number.isInteger(paymentDayRaw) && paymentDayRaw >= 1 && paymentDayRaw <= 31
                    ? paymentDayRaw
                    : startDate.getDate();
                let year = startDate.getFullYear();
                let month = startDate.getMonth();
                let day = Math.min(paymentDay, new Date(year, month + 1, 0).getDate());
                let cursor = new Date(year, month, day);
                if (cursor.getTime() < startDate.getTime()) {
                    if (isYearly) year += 1;
                    else month += 1;
                    day = Math.min(paymentDay, new Date(year, month + 1, 0).getDate());
                    cursor = new Date(year, month, day);
                }
                let count = 0;
                const maxCycles = isYearly ? 400 : 4800;
                for (let i = 0; i < maxCycles; i += 1) {
                    if (cursor.getTime() > upperBound.getTime()) break;
                    count += 1;
                    year = cursor.getFullYear() + (isYearly ? 1 : 0);
                    month = cursor.getMonth() + (isYearly ? 0 : 1);
                    day = Math.min(paymentDay, new Date(year, month + 1, 0).getDate());
                    cursor = new Date(year, month, day);
                }
                uncappedCount = upperBound.getTime() >= startDate.getTime() ? Math.max(1, count) : count;
            }
        }

        const count = termCap > 0 ? Math.min(uncappedCount, termCap) : uncappedCount;
        return {
            count,
            uncappedCount,
            storedCount,
            differs: count !== storedCount,
            termCap
        };
    };

    const buildFirstBillingDate = (startDate, paymentDay, frequency) => {
        if (!startDate) return null;
        if (frequency === 'single') return new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
        const normalizedDay = Number.isInteger(paymentDay) && paymentDay >= 1 && paymentDay <= 31
            ? paymentDay
            : startDate.getDate();
        let year = startDate.getFullYear();
        let month = startDate.getMonth();
        let candidate = new Date(year, month, Math.min(normalizedDay, new Date(year, month + 1, 0).getDate()));
        if (candidate.getTime() < startDate.getTime()) {
            if (frequency === 'yearly') year += 1;
            else month += 1;
            candidate = new Date(year, month, Math.min(normalizedDay, new Date(year, month + 1, 0).getDate()));
        }
        return candidate;
    };

    const getNextInsuranceBillingDateKey = (source, now = new Date()) => {
        const startDate = parseDateKeySafe(source?.insuranceStartDate);
        if (!startDate) return '';
        const frequency = source?.premiumFrequency;
        const endDate = parseDateKeySafe(source?.insuranceEndDate || '');
        const paymentDay = Number(source?.insurancePaymentDay);
        if (frequency === 'single') {
            const todayOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const startOnly = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
            if (endDate && startOnly.getTime() > endDate.getTime()) return '';
            return startOnly.getTime() >= todayOnly.getTime() ? toDateKeySafe(startOnly) : '';
        }
        let cursor = buildFirstBillingDate(startDate, paymentDay, frequency);
        if (!cursor) return '';
        const todayOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const maxCycles = frequency === 'yearly' ? 200 : 2400;
        for (let i = 0; i < maxCycles; i += 1) {
            if (endDate && cursor.getTime() > endDate.getTime()) return '';
            if (cursor.getTime() >= todayOnly.getTime()) return toDateKeySafe(cursor);
            const nextYear = cursor.getFullYear() + (frequency === 'yearly' ? 1 : 0);
            const nextMonth = cursor.getMonth() + (frequency === 'yearly' ? 0 : 1);
            const normalizedDay = Number.isInteger(paymentDay) && paymentDay >= 1 && paymentDay <= 31 ? paymentDay : cursor.getDate();
            cursor = new Date(nextYear, nextMonth, Math.min(normalizedDay, new Date(nextYear, nextMonth + 1, 0).getDate()));
        }
        return '';
    };

    const describeInsuranceBasis = (basisKey, tByLang) => {
        const row = BASIS_TEXT[basisKey] || BASIS_TEXT.unfilled;
        if (typeof tByLang === 'function') return tByLang(row[0], row[1], row[2]);
        return row[0];
    };

    const getAssetIncludedValueOrig = (asset) => {
        if (!asset || asset.category !== 'INSURANCE') {
            return Number(asset?.quantity || 0) * Number(asset?.currentPrice || 0);
        }
        const inclusion = resolveInsuranceInclusion(asset);
        if (!inclusion.included) return 0;
        const basis = resolveInsuranceValueBasis(asset);
        return basis.filled ? basis.amount : 0;
    };

    window.APP_INSURANCE_POLICY_SUMMARY = {
        PROTECTION_SUBTYPES,
        LIFE_SUBTYPES,
        INVESTMENT_SUBTYPES,
        resolveInsuranceInclusion,
        resolveInsuranceValueBasis,
        resolveDisplayedPremiumPaidCount,
        getNextInsuranceBillingDateKey,
        describeInsuranceBasis,
        getAssetIncludedValueOrig,
        sumInsuranceFundMarketValue
    };
})();
