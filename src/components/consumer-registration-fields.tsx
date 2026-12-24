"use client";

import { useState } from "react";
import { CustomDropdown } from "@/components/custom-dropdown";

export function ConsumerRegistrationFields({
  id,
  registrationEnabled = false,
  projectEnabled = false,
}: {
  id: string;
  registrationEnabled?: boolean;
  projectEnabled?: boolean;
}) {
  const [registration, setRegistration] = useState(registrationEnabled);
  const [project, setProject] = useState(projectEnabled && registrationEnabled);

  return (
    <>
      <label htmlFor={`${id}-registration`}>
        Registration policy
        <CustomDropdown
          aria-label="Registration policy"
          id={`${id}-registration`}
          name="selfRegistrationEnabled"
          required
          value={String(registration)}
          onValueChange={(value) => {
            setRegistration(value === "true");
            if (value !== "true") setProject(false);
          }}
          options={[
            { value: "false", label: "Invite only" },
            { value: "true", label: "Public registration" },
          ]}
        />
      </label>
      <label htmlFor={`${id}-personal-projects`}>
        Personal project provisioning
        <CustomDropdown
          aria-label="Personal project provisioning"
          id={`${id}-personal-projects`}
          name="selfServiceProjectEnabled"
          disabled={!registration}
          value={String(project && registration)}
          onValueChange={(value) => setProject(value === "true")}
          options={[
            { value: "false", label: "Disabled" },
            { value: "true", label: "Enabled" },
          ]}
        />
      </label>
    </>
  );
}
