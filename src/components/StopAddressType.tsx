import { useId } from "react";
import { stopAddressTypeLabels, stopAddressTypes, type BookingStop } from "../../shared/booking";
import { useLanguage } from "../lib/i18n";

type AddressType = BookingStop["addressType"];

export function StopAddressType({ value, onChange }: { value: AddressType; onChange: (value: AddressType) => void }) {
  const groupId = useId();
  const { language } = useLanguage();
  return (
    <fieldset className="stop-type">
      <legend>{language === "zh" ? "地址类型（选填）" : "Address type (optional)"}</legend>
      <div className="stop-type-options">
        {stopAddressTypes.map(type => (
          <label className="simple-check" key={type}>
            <input type="radio" name={groupId} value={type} checked={value === type} onChange={() => onChange(type)} />
            {stopAddressTypeLabels[type][language]}
          </label>
        ))}
        {value && <button className="inline-button" type="button" onClick={() => onChange(undefined)}>
          {language === "zh" ? "清除" : "Clear"}
        </button>}
      </div>
    </fieldset>
  );
}
