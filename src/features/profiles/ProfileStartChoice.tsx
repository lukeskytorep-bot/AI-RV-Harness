import { useId } from "react";
import type { getCopy } from "../../i18n";

interface ProfileStartChoiceProps {
  copy: ReturnType<typeof getCopy>;
  cleanStart: boolean;
  disabled?: boolean;
  onChange: (cleanStart: boolean) => void;
}

export function ProfileStartChoice({ copy, cleanStart, disabled, onChange }: ProfileStartChoiceProps) {
  const name = useId();
  return (
    <fieldset className="profile-start-choice" disabled={disabled}>
      <legend>{copy.profileStartMode}</legend>
      <div className="profile-start-options">
        <label>
          <input type="radio" name={name} checked={!cleanStart} onChange={() => onChange(false)} />
          <span>{copy.profileStartStandard}</span>
        </label>
        <label>
          <input type="radio" name={name} checked={cleanStart} onChange={() => onChange(true)} />
          <span>{copy.profileStartClean}</span>
        </label>
      </div>
      <small>{cleanStart ? copy.profileStartCleanLead : copy.profileStartStandardLead}</small>
    </fieldset>
  );
}
