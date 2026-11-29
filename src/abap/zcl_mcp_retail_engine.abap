CLASS zcl_mcp_retail_engine DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  " Retail part of the MCP engine (optional). Reached through ZCL_MCP_CUST_ENGINE, which hands
  " every retail_* operation to HANDLE. Retail master data the standard way, headless:
  "
  "   retail_check       R  readiness of sites, assortments and articles for listing and sale:
  "                         the settings that block a retail flow without an error (RFC server
  "                         group DEFAULT, TWPA-LIKON, plant profile, listing procedure, merchandise
  "                         categories of an assortment, article category, sales views), each
  "                         finding with the transaction that fixes it
  "   retail_assortment  W  create or extend an assortment with SAP's BAPI_ASSORTMENT_MAINTAINDATA:
  "                         header and name, merchandise categories (WRS6) and users (WRSZ)
  "   retail_merchcat    W  a merchandise category copied from a reference category the way SAP's
  "                         ALE inbound creates one: its class of type 026 (CLMA_CLASS_CREATE), then
  "                         T023/T023T with change documents (MERCHANDISE_GROUP_MODIFY_ALE)
  "   retail_article     W  a retail article copied from a reference article with SAP's
  "                         BAPI_MATERIAL_MAINTAINDATA_RT (as MM41): basic, retail, sales and tax
  "                         data, units of measure, with its own name, EAN and merchandise category
  "
  " Nothing is written without COMMIT = 'X'. A dry run of retail_assortment and retail_article
  " calls the BAPI and rolls back, so it reports SAP's own validation messages; retail_merchcat's
  " function commits itself, so its dry run only plans. SAP's functions check their own
  " authorizations; the reads check S_TABU_DIS display (VIEW_AUTHORITY_CHECK) per table.
  " Retail tables and types are named only dynamically, so the class activates on any release.
  " The engine, its modes, installation and authorizations: see ZCL_MCP_CUST_ENGINE.
  " Project and full documentation: https://github.com/netweaver1970/abap-config-mcp
  PUBLIC SECTION.
    CLASS-METHODS handle
      IMPORTING iv_json        TYPE string
                iv_version     TYPE string
      RETURNING VALUE(rv_json) TYPE string.

  PRIVATE SECTION.
    TYPES: BEGIN OF ty_req,
             operation   TYPE string,
             sites       TYPE string,     " retail_check: comma-separated
             assortments TYPE string,     " retail_check: comma-separated
             articles    TYPE string,     " retail_check: comma-separated
             commit      TYPE abap_bool,
             assortment  TYPE string,     " retail_assortment
             name        TYPE string,     " retail_assortment / retail_merchcat / retail_article: name
             sotyp       TYPE string,     " retail_assortment: A store, B distribution centre, C general
             vkorg       TYPE string,
             vtweg       TYPE string,
             valid_from  TYPE string,
             merch_cats  TYPE string,     " retail_assortment: MATKL or MATKL:grade, comma-separated
             users       TYPE string,     " retail_assortment: sites, comma-separated
             ref_assortment TYPE string,  " retail_assortment: also add this assortment's merchandise categories
             matkl       TYPE string,     " retail_merchcat: new category; retail_article: its category
             ref_matkl   TYPE string,     " retail_merchcat: reference category
             ref_article TYPE string,     " retail_article
             article     TYPE string,     " retail_article: new number (blank = internal number)
             ean         TYPE string,     " retail_article: main EAN of the base unit
           END OF ty_req.

    TYPES: BEGIN OF ty_resp,
             status    TYPE string,
             operation TYPE string,
             version   TYPE string,
             messages  TYPE stringtab,
             data_json TYPE string,
           END OF ty_resp.

    TYPES: BEGIN OF ty_fv,
             field TYPE string,
             value TYPE string,
           END OF ty_fv,
           ty_fv_tt  TYPE STANDARD TABLE OF ty_fv WITH DEFAULT KEY,
           ty_rows   TYPE STANDARD TABLE OF ty_fv_tt WITH DEFAULT KEY.

    TYPES: BEGIN OF ty_find,
             level  TYPE string,   " E blocks, W may block, I information, OK passed
             area   TYPE string,   " SYSTEM, SITE, ASSORTMENT, ARTICLE, LISTING
             object TYPE string,
             check  TYPE string,
             text   TYPE string,
             fix    TYPE string,   " what to do, with the transaction
           END OF ty_find,
           ty_find_tt TYPE STANDARD TABLE OF ty_find WITH DEFAULT KEY.

    TYPES: BEGIN OF ty_par,
             name TYPE string,
             kind TYPE i,
             ref  TYPE REF TO data,
           END OF ty_par,
           ty_par_tt TYPE STANDARD TABLE OF ty_par WITH DEFAULT KEY.

    TYPES: BEGIN OF ty_written,
             object  TYPE string,
             planned TYPE stringtab,   " what is (or would be) written
             result  TYPE string,
           END OF ty_written.

    CLASS-METHODS retail_check      IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.
    CLASS-METHODS retail_assortment IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.
    CLASS-METHODS retail_merchcat   IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.
    CLASS-METHODS retail_article    IMPORTING is_req TYPE ty_req RETURNING VALUE(rs_resp) TYPE ty_resp.

    CLASS-METHODS check_system   CHANGING ct_find TYPE ty_find_tt.
    CLASS-METHODS check_site     IMPORTING iv_site TYPE string CHANGING ct_find TYPE ty_find_tt.
    CLASS-METHODS check_assortment IMPORTING iv_asort TYPE string CHANGING ct_find TYPE ty_find_tt.
    CLASS-METHODS check_article  IMPORTING iv_matnr TYPE string it_asorts TYPE stringtab
                                 CHANGING  ct_find  TYPE ty_find_tt.

    "! T001W exists in the dictionary (not on CAR, BW and other non-ERP systems).
    CLASS-METHODS has_plants RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS may_read
      IMPORTING iv_table     TYPE string
      RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS fm_exists
      IMPORTING iv_fm        TYPE string
      RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS valid_key
      IMPORTING iv_key       TYPE string
                iv_len       TYPE i
      RETURNING VALUE(rv_ok) TYPE abap_bool.
    CLASS-METHODS split_list
      IMPORTING iv_list        TYPE string
      RETURNING VALUE(rt_list) TYPE stringtab.
    CLASS-METHODS q
      IMPORTING iv_value       TYPE string
      RETURNING VALUE(rv_lit)  TYPE string.
    CLASS-METHODS matnr_in
      IMPORTING iv_matnr       TYPE string
      RETURNING VALUE(rv_matnr) TYPE string.
    CLASS-METHODS matnr_out
      IMPORTING iv_matnr       TYPE string
      RETURNING VALUE(rv_matnr) TYPE string.
    CLASS-METHODS cust_of
      IMPORTING iv_site        TYPE string
      RETURNING VALUE(rv_cust) TYPE string.
    CLASS-METHODS fv_of
      IMPORTING is_row       TYPE any
      RETURNING VALUE(rt_fv) TYPE ty_fv_tt.
    CLASS-METHODS row_of
      IMPORTING iv_table     TYPE string
                iv_where     TYPE string
      RETURNING VALUE(rt_fv) TYPE ty_fv_tt.
    CLASS-METHODS rows_of
      IMPORTING iv_table       TYPE string
                iv_where       TYPE string
                iv_max         TYPE i DEFAULT 500
      RETURNING VALUE(rt_rows) TYPE ty_rows.
    CLASS-METHODS count_of
      IMPORTING iv_table      TYPE string
                iv_where      TYPE string
      RETURNING VALUE(rv_n)   TYPE i.
    CLASS-METHODS value_of
      IMPORTING it_fv           TYPE ty_fv_tt
                iv_field        TYPE string
      RETURNING VALUE(rv_value) TYPE string.
    CLASS-METHODS add
      IMPORTING iv_level  TYPE string
                iv_area   TYPE string
                iv_object TYPE string
                iv_check  TYPE string
                iv_text   TYPE string
                iv_fix    TYPE string OPTIONAL
      CHANGING  ct_find   TYPE ty_find_tt.

    "! A data object of the type of one parameter of a function module (table for TABLES).
    CLASS-METHODS param_ref
      IMPORTING iv_fm         TYPE string
                iv_param      TYPE string
      RETURNING VALUE(rr_ref) TYPE REF TO data.
    CLASS-METHODS new_line
      IMPORTING ir_table      TYPE REF TO data
      RETURNING VALUE(rr_line) TYPE REF TO data.
    CLASS-METHODS set
      IMPORTING ir_line  TYPE REF TO data
                iv_field TYPE string
                iv_value TYPE any.
    CLASS-METHODS get
      IMPORTING ir_line        TYPE REF TO data
                iv_field       TYPE string
      RETURNING VALUE(rv_value) TYPE string.
    CLASS-METHODS append
      IMPORTING ir_table TYPE REF TO data
                ir_line  TYPE REF TO data.
    "! Fill the fields of a BAPI line from a database row with the same data element.
    CLASS-METHODS copy_by_roll
      IMPORTING it_src       TYPE ty_fv_tt
                iv_src_table TYPE string
                ir_line      TYPE REF TO data
                it_skip      TYPE stringtab OPTIONAL.
    "! The X structure of a BAPI line: key fields copied, every filled data field flagged.
    CLASS-METHODS x_line
      IMPORTING ir_line       TYPE REF TO data
                ir_xtable     TYPE REF TO data
      RETURNING VALUE(rr_x)   TYPE REF TO data.
    CLASS-METHODS call_fm
      IMPORTING iv_fm        TYPE string
                it_par       TYPE ty_par_tt
      CHANGING  ct_messages  TYPE stringtab
      RETURNING VALUE(rv_rc) TYPE i.
    "! Messages of a BAPI return parameter (structure or table); returns the number of errors.
    CLASS-METHODS return_messages
      IMPORTING ir_return      TYPE REF TO data
      CHANGING  ct_messages    TYPE stringtab
      RETURNING VALUE(rv_errors) TYPE i.
    CLASS-METHODS bapi_end
      IMPORTING iv_commit TYPE abap_bool.
    CLASS-METHODS to_json
      IMPORTING ia_data        TYPE any
      RETURNING VALUE(rv_json) TYPE string.
ENDCLASS.



CLASS zcl_mcp_retail_engine IMPLEMENTATION.

  METHOD handle.
    DATA: ls_req  TYPE ty_req,
          ls_resp TYPE ty_resp.
    TRY.
        /ui2/cl_json=>deserialize( EXPORTING json = iv_json pretty_name = /ui2/cl_json=>pretty_mode-none
                                   CHANGING data = ls_req ).
        IF has_plants( ) = abap_false.
          ls_resp-status = 'error'.
          APPEND |{ ls_req-operation } stopped: this system has no plants (no table T001W), so it has no retail master data. | &&
                 |Run it on the ERP / S/4HANA system that holds the sites.| TO ls_resp-messages.
        ELSE.
          CASE to_lower( ls_req-operation ).
            WHEN 'retail_check'.      ls_resp = retail_check( ls_req ).
            WHEN 'retail_assortment'. ls_resp = retail_assortment( ls_req ).
            WHEN 'retail_merchcat'.   ls_resp = retail_merchcat( ls_req ).
            WHEN 'retail_article'.    ls_resp = retail_article( ls_req ).
            WHEN OTHERS.
              ls_resp-status = 'error'.
              APPEND |Unknown operation: '{ ls_req-operation }'| TO ls_resp-messages.
          ENDCASE.
        ENDIF.
      CATCH cx_root INTO DATA(lx).
        ls_resp-status = 'error'.
        APPEND |{ ls_req-operation } stopped: { lx->get_text( ) }| TO ls_resp-messages.
    ENDTRY.
    IF ls_resp-status IS INITIAL.
      ls_resp-status = 'ok'.
    ENDIF.
    ls_resp-operation = ls_req-operation.
    ls_resp-version   = iv_version.
    rv_json = to_json( ls_resp ).
  ENDMETHOD.



  METHOD retail_check.
    DATA lt_find TYPE ty_find_tt.
    DATA(lt_sites)  = split_list( is_req-sites ).
    DATA(lt_asorts) = split_list( is_req-assortments ).
    DATA(lt_arts)   = split_list( is_req-articles ).

    LOOP AT VALUE stringtab( ( `T001W` ) ( `WRS1` ) ( `MARA` ) ) INTO DATA(lv_tab).
      IF may_read( lv_tab ) = abap_false.
        rs_resp-status = 'error'.
        APPEND |retail_check stopped: no display authorization for { lv_tab } (S_TABU_DIS / S_TABU_NAM).| TO rs_resp-messages.
        RETURN.
      ENDIF.
    ENDLOOP.

    check_system( CHANGING ct_find = lt_find ).
    LOOP AT lt_sites INTO DATA(lv_site).
      IF valid_key( iv_key = lv_site iv_len = 4 ) = abap_false.
        add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = lv_site iv_check = 'INPUT'
                       iv_text = |'{ lv_site }' is not a site number (1 to 4 letters or digits).| CHANGING ct_find = lt_find ).
        CONTINUE.
      ENDIF.
      check_site( EXPORTING iv_site = lv_site CHANGING ct_find = lt_find ).
    ENDLOOP.
    LOOP AT lt_asorts INTO DATA(lv_asort).
      IF valid_key( iv_key = lv_asort iv_len = 10 ) = abap_false.
        add( EXPORTING iv_level = 'E' iv_area = 'ASSORTMENT' iv_object = lv_asort iv_check = 'INPUT'
                       iv_text = |'{ lv_asort }' is not an assortment number.| CHANGING ct_find = lt_find ).
        CONTINUE.
      ENDIF.
      check_assortment( EXPORTING iv_asort = lv_asort CHANGING ct_find = lt_find ).
    ENDLOOP.
    LOOP AT lt_arts INTO DATA(lv_art).
      IF valid_key( iv_key = lv_art iv_len = 40 ) = abap_false.
        add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_art iv_check = 'INPUT'
                       iv_text = |'{ lv_art }' is not an article number.| CHANGING ct_find = lt_find ).
        CONTINUE.
      ENDIF.
      check_article( EXPORTING iv_matnr = lv_art it_asorts = lt_asorts CHANGING ct_find = lt_find ).
    ENDLOOP.

    rs_resp-status    = 'ok'.
    rs_resp-data_json = to_json( lt_find ).
  ENDMETHOD.


  METHOD check_system.
    " the RFC server group the listing's parallel WLK1 update runs on (RZ12); without it SAP's
    " listing reports success and writes no listing conditions
    IF count_of( iv_table = `RZLLITAB` iv_where = |CLASSNAME = 'DEFAULT' AND GROUPTYPE = 'S'| ) = 0.
      add( EXPORTING iv_level = 'E' iv_area = 'SYSTEM' iv_object = 'RZ12' iv_check = 'RFC_GROUP_DEFAULT'
                     iv_text = `There is no RFC server group DEFAULT. SAP's listing runs its WLK1 update in parallel on it ` &&
                               `and, without it, reports success but writes no listing conditions.`
                     iv_fix  = `RZ12: create the server group DEFAULT with this system's application servers.`
           CHANGING ct_find = ct_find ).
    ELSE.
      add( EXPORTING iv_level = 'OK' iv_area = 'SYSTEM' iv_object = 'RZ12' iv_check = 'RFC_GROUP_DEFAULT'
                     iv_text = `RFC server group DEFAULT exists.` CHANGING ct_find = ct_find ).
    ENDIF.

    DATA(lt_twpa) = row_of( iv_table = `TWPA` iv_where = `` ).
    IF lt_twpa IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SYSTEM' iv_object = 'TWPA' iv_check = 'RETAIL_PARAMETERS'
                     iv_text = `The general retail parameters (TWPA) are missing for this client.`
                     iv_fix  = `SPRO Logistics General > Retail > General Control Parameters (WSS1 and related).` CHANGING ct_find = ct_find ).
    ELSE.
      IF value_of( it_fv = lt_twpa iv_field = `LIKON` ) = 'X'.
        add( EXPORTING iv_level = 'E' iv_area = 'SYSTEM' iv_object = 'TWPA-LIKON' iv_check = 'LISTING_CONDITIONS_OFF'
                       iv_text = `"Create listing conditions" is set to no (TWPA-LIKON = X): SAP's listing then writes no WLK1 ` &&
                                 `rows and still reports success.`
                       iv_fix  = `WSS1 (report RWSORT10): switch listing conditions on, then list again.` CHANGING ct_find = ct_find ).
      ELSE.
        add( EXPORTING iv_level = 'OK' iv_area = 'SYSTEM' iv_object = 'TWPA-LIKON' iv_check = 'LISTING_CONDITIONS_OFF'
                       iv_text = `Listing conditions are created (TWPA-LIKON blank).` CHANGING ct_find = ct_find ).
      ENDIF.
      IF value_of( it_fv = lt_twpa iv_field = `VLGFI` ) IS INITIAL OR value_of( it_fv = lt_twpa iv_field = `VLGVZ` ) IS INITIAL.
        add( EXPORTING iv_level = 'W' iv_area = 'SYSTEM' iv_object = 'TWPA-VLGFI/VLGVZ' iv_check = 'REFERENCE_SITES'
                       iv_text = |No reference store and/or DC for the article master (TWPA-VLGFI '{ value_of( it_fv = lt_twpa iv_field = `VLGFI` ) }', | &&
                                 |VLGVZ '{ value_of( it_fv = lt_twpa iv_field = `VLGVZ` ) }'). The listing extends an article to the sites with the | &&
                                 |site data it has at these reference sites; without them it lists (WLK1) but creates no site data (MARC).|
                       iv_fix  = `SPRO Logistics General > Retail > General Control Parameters: set the reference store and DC, and maintain the articles' data there (MM42).`
             CHANGING ct_find = ct_find ).
      ENDIF.
      IF value_of( it_fv = lt_twpa iv_field = `WKZWA` ) IS NOT INITIAL.
        add( EXPORTING iv_level = 'I' iv_area = 'SYSTEM' iv_object = 'TWPA-WKZWA' iv_check = 'MC_REFERENCE_ARTICLE'
                       iv_text = `Each merchandise category needs a merchandise category article (TWPA-WKZWA set).`
                       iv_fix  = `WG21/WG22: create the merchandise category article (article category 30 or 20) per category.` CHANGING ct_find = ct_find ).
      ENDIF.
    ENDIF.

    LOOP AT VALUE stringtab( ( `EXECUTE_LISTING_ART_ASSORT_RFC` ) ( `RFM_SITE_COPY_FROM_REFSITE_RFC` )
                             ( `BAPI_ASSORTMENT_MAINTAINDATA` ) ( `BAPI_MATERIAL_MAINTAINDATA_RT` )
                             ( `MERCHANDISE_GROUP_MODIFY_ALE` ) ) INTO DATA(lv_fm).
      IF fm_exists( lv_fm ) = abap_false.
        add( EXPORTING iv_level = 'W' iv_area = 'SYSTEM' iv_object = lv_fm iv_check = 'STANDARD_FUNCTION'
                       iv_text = |SAP's { lv_fm } does not exist on this release; the matching action is not available here.|
             CHANGING ct_find = ct_find ).
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD check_site.
    DATA(lt_w) = row_of( iv_table = `T001W` iv_where = |WERKS = { q( iv_site ) }| ).
    IF lt_w IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'EXISTS'
                     iv_text = |Site { iv_site } does not exist (T001W).|
                     iv_fix  = `customizing_write(action: "site_copy") from a reference site of the same kind.` CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    DATA(lv_vlfkz) = value_of( it_fv = lt_w iv_field = `VLFKZ` ).
    DATA(lv_kunnr) = value_of( it_fv = lt_w iv_field = `KUNNR` ).
    DATA(lv_kind)  = COND string( WHEN lv_vlfkz = 'A' THEN `store` WHEN lv_vlfkz = 'B' THEN `distribution centre` ELSE `plant` ).
    IF lv_vlfkz IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'RETAIL_SITE'
                     iv_text = |{ iv_site } is a plant, not a retail site (T001W-VLFKZ blank).|
                     iv_fix  = `Create retail sites with WB01 or site_copy, not as plain plants.` CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    IF lv_kunnr IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'CUSTOMER'
                     iv_text = |{ iv_site } ({ lv_kind }) has no customer (T001W-KUNNR): it has no site master data yet.|
                     iv_fix  = `site_copy completes it with SAP's standard copy (business partner, customer, WRF1).` CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    DATA(lt_wrf1) = row_of( iv_table = `WRF1` iv_where = |LOCNR = { q( lv_kunnr ) }| ).
    DATA(lv_betrp) = value_of( it_fv = lt_wrf1 iv_field = `BETRP` ).
    IF lt_wrf1 IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'SITE_MASTER'
                     iv_text = |{ iv_site } has no site master data (WRF1 for customer { lv_kunnr }).|
                     iv_fix  = `site_copy, or WB02.` CHANGING ct_find = ct_find ).
    ELSE.
      add( EXPORTING iv_level = 'OK' iv_area = 'SITE' iv_object = iv_site iv_check = 'SITE_MASTER'
                     iv_text = |{ iv_site } is a { lv_kind } with customer { lv_kunnr } and site profile { lv_betrp }.|
           CHANGING ct_find = ct_find ).
    ENDIF.
    IF count_of( iv_table = `RFM_SITE_C_WRF1` iv_where = |WERKS = { q( iv_site ) }| ) = 0
    AND count_of( iv_table = `DD02L` iv_where = |TABNAME = 'RFM_SITE_C_WRF1' AND AS4LOCAL = 'A'| ) > 0.
      add( EXPORTING iv_level = 'W' iv_area = 'SITE' iv_object = iv_site iv_check = 'PLANT_PROFILE'
                     iv_text = |{ iv_site } has no plant profile row (RFM_SITE_C_WRF1). Sites made with WB01 have none; SAP's site copy | &&
                               |and "Manage Retail Sites" stop without it (RFM_SITE_MASTER 001) when this site is the target.|
                     iv_fix  = `"Maintain Retail Site Parameters" (view V_RFM_SITE_CUST2), or let site_copy write it for new sites.`
           CHANGING ct_find = ct_find ).
    ENDIF.
    IF lv_betrp IS NOT INITIAL AND value_of( it_fv = row_of( iv_table = `TWRF2` iv_where = |BETRP = { q( lv_betrp ) }| )
                                             iv_field = `BP_GRP_SITE` ) IS INITIAL.
      add( EXPORTING iv_level = 'W' iv_area = 'SITE' iv_object = iv_site iv_check = 'BP_GROUPING'
                     iv_text = |Site profile { lv_betrp } has no business partner grouping for sites (TWRF2-BP_GRP_SITE): | &&
                               |copying sites with this profile cannot create their partners.|
                     iv_fix  = `SPRO Retail > Master Data > Site Data > Control Data > Define Site Profiles.` CHANGING ct_find = ct_find ).
    ENDIF.
    DATA(lt_kna1) = row_of( iv_table = `KNA1` iv_where = |KUNNR = { q( lv_kunnr ) }| ).
    IF lt_kna1 IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'CUSTOMER'
                     iv_text = |The site customer { lv_kunnr } does not exist (KNA1).| CHANGING ct_find = ct_find ).
    ELSE.
      IF value_of( it_fv = lt_kna1 iv_field = `WERKS` ) <> iv_site.
        add( EXPORTING iv_level = 'W' iv_area = 'SITE' iv_object = iv_site iv_check = 'CUSTOMER_PLANT'
                       iv_text = |Customer { lv_kunnr } is not linked back to the site (KNA1-WERKS '{ value_of( it_fv = lt_kna1 iv_field = `WERKS` ) }').|
                       iv_fix  = `WB02, or the business partner's customer data.` CHANGING ct_find = ct_find ).
      ENDIF.
      IF value_of( it_fv = lt_kna1 iv_field = `ADRNR` ) <> value_of( it_fv = lt_w iv_field = `ADRNR` ).
        add( EXPORTING iv_level = 'I' iv_area = 'SITE' iv_object = iv_site iv_check = 'ADDRESS'
                       iv_text = |The site and its customer have different addresses (T001W-ADRNR { value_of( it_fv = lt_w iv_field = `ADRNR` ) }, | &&
                                 |KNA1-ADRNR { value_of( it_fv = lt_kna1 iv_field = `ADRNR` ) }); WB01 and SAP's site copy share one.|
             CHANGING ct_find = ct_find ).
      ENDIF.
    ENDIF.
    " the assortments the site uses
    DATA(lv_users) = count_of( iv_table = `WRSZ` iv_where = |LOCNR = { q( lv_kunnr ) }| ).
    IF lv_users = 0.
      add( EXPORTING iv_level = 'E' iv_area = 'SITE' iv_object = iv_site iv_check = 'ASSORTMENT_USER'
                     iv_text = |{ iv_site } is assigned to no assortment (WRSZ): nothing can be listed to it.|
                     iv_fix  = `customizing_write(action: "retail_assortment") with users: [site], or WSOA2.` CHANGING ct_find = ct_find ).
    ELSE.
      add( EXPORTING iv_level = 'OK' iv_area = 'SITE' iv_object = iv_site iv_check = 'ASSORTMENT_USER'
                     iv_text = |{ iv_site } uses { lv_users } assortment(s).| CHANGING ct_find = ct_find ).
    ENDIF.
    DATA(lv_vkorg) = value_of( it_fv = lt_w iv_field = `VKORG` ).
    DATA(lv_vtweg) = value_of( it_fv = lt_w iv_field = `VTWEG` ).
    IF lv_vkorg IS NOT INITIAL
    AND count_of( iv_table = `KNVV` iv_where = |KUNNR = { q( lv_kunnr ) } AND VKORG = { q( lv_vkorg ) } AND VTWEG = { q( lv_vtweg ) }| ) = 0.
      add( EXPORTING iv_level = 'W' iv_area = 'SITE' iv_object = iv_site iv_check = 'SALES_AREA'
                     iv_text = |Customer { lv_kunnr } has no sales data for the site's sales area { lv_vkorg }/{ lv_vtweg } (KNVV): | &&
                               |store orders and POS sales for it can fail.|
                     iv_fix  = `Business partner role FLCU01 with that sales area (BP), or site_copy with a reference that has one.`
           CHANGING ct_find = ct_find ).
    ENDIF.
  ENDMETHOD.


  METHOD check_assortment.
    DATA(lt_a) = row_of( iv_table = `WRS1` iv_where = |ASORT = { q( iv_asort ) }| ).
    IF lt_a IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'EXISTS'
                     iv_text = |Assortment { iv_asort } does not exist (WRS1).|
                     iv_fix  = `customizing_write(action: "retail_assortment") to create it.` CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    DATA(lv_vkorg) = value_of( it_fv = lt_a iv_field = `VKORG` ).
    DATA(lv_vtweg) = value_of( it_fv = lt_a iv_field = `VTWEG` ).
    DATA(lv_users) = count_of( iv_table = `WRSZ` iv_where = |ASORT = { q( iv_asort ) }| ).
    DATA(lv_mcs)   = count_of( iv_table = `WRS6` iv_where = |ASORT = { q( iv_asort ) }| ).
    DATA(lv_text)  = value_of( it_fv = row_of( iv_table = `WRST` iv_where = |ASORT = { q( iv_asort ) } AND SPRAS = { q( CONV string( sy-langu ) ) }| )
                               iv_field = `NAME1` ).
    add( EXPORTING iv_level = 'OK' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'EXISTS'
                   iv_text = |Assortment { iv_asort } "{ lv_text }" (type { value_of( it_fv = lt_a iv_field = `SOTYP` ) }, sales area { lv_vkorg }/{ lv_vtweg }), | &&
                             |{ lv_users } user(s), { lv_mcs } merchandise categor{ COND string( WHEN lv_mcs = 1 THEN `y` ELSE `ies` ) }.|
         CHANGING ct_find = ct_find ).
    IF lv_users = 0.
      add( EXPORTING iv_level = 'E' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'USERS'
                     iv_text = |Assortment { iv_asort } has no users (WRSZ): a listing into it reaches no site.|
                     iv_fix  = `customizing_write(action: "retail_assortment") with users: [sites], or WSOA2.` CHANGING ct_find = ct_find ).
    ENDIF.
    IF lv_mcs = 0.
      add( EXPORTING iv_level = 'W' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'MERCHANDISE_CATEGORIES'
                     iv_text = |Assortment { iv_asort } has no merchandise categories (WRS6). A listing procedure with a profile (P) or | &&
                               |classification (K) step, such as 01, stops with WM 589 for it.|
                     iv_fix  = `customizing_write(action: "retail_assortment") with merchCats, or WSOA2.` CHANGING ct_find = ct_find ).
    ENDIF.
    IF lv_vkorg IS NOT INITIAL
    AND count_of( iv_table = `TVKOV` iv_where = |VKORG = { q( lv_vkorg ) } AND VTWEG = { q( lv_vtweg ) }| ) = 0.
      add( EXPORTING iv_level = 'E' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'SALES_AREA'
                     iv_text = |The assortment's distribution chain { lv_vkorg }/{ lv_vtweg } is not defined (TVKOV).| CHANGING ct_find = ct_find ).
    ENDIF.
    " users that are not retail sites any more
    LOOP AT rows_of( iv_table = `WRSZ` iv_where = |ASORT = { q( iv_asort ) }| iv_max = 200 ) INTO DATA(lt_u).
      DATA(lv_locnr) = value_of( it_fv = lt_u iv_field = `LOCNR` ).
      CHECK lv_locnr IS NOT INITIAL.
      IF count_of( iv_table = `WRF1` iv_where = |LOCNR = { q( lv_locnr ) }| ) = 0.
        add( EXPORTING iv_level = 'W' iv_area = 'ASSORTMENT' iv_object = iv_asort iv_check = 'USER_SITE'
                       iv_text = |User { lv_locnr } of assortment { iv_asort } has no site master data (WRF1).| CHANGING ct_find = ct_find ).
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD check_article.
    DATA(lv_matnr) = matnr_in( iv_matnr ).
    DATA(lv_show)  = matnr_out( lv_matnr ).
    DATA(lt_m) = row_of( iv_table = `MARA` iv_where = |MATNR = { q( lv_matnr ) }| ).
    IF lt_m IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'EXISTS'
                     iv_text = |Article { lv_show } does not exist (MARA).|
                     iv_fix  = `customizing_write(action: "retail_article") from a reference article.` CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    DATA(lv_attyp) = value_of( it_fv = lt_m iv_field = `ATTYP` ).
    DATA(lv_matkl) = value_of( it_fv = lt_m iv_field = `MATKL` ).
    IF lv_attyp IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'ARTICLE_CATEGORY'
                     iv_text = |{ lv_show } has no article category (MARA-ATTYP blank): it is a material, not a retail article, and | &&
                               |cannot be listed or sold (MG 531 / WM 740). The category cannot be added later.|
                     iv_fix  = `Create it again as a retail article (ATTYP 00), e.g. retail_article from a retail reference article.`
           CHANGING ct_find = ct_find ).
      RETURN.
    ENDIF.
    IF value_of( it_fv = lt_m iv_field = `LVORM` ) IS NOT INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'DELETION_FLAG'
                     iv_text = |{ lv_show } is flagged for deletion (MARA-LVORM).| CHANGING ct_find = ct_find ).
    ENDIF.
    IF count_of( iv_table = `T023` iv_where = |MATKL = { q( lv_matkl ) }| ) = 0.
      add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'MERCHANDISE_CATEGORY'
                     iv_text = |The article's merchandise category { lv_matkl } does not exist (T023).| CHANGING ct_find = ct_find ).
    ENDIF.
    DATA(lt_maw1) = row_of( iv_table = `MAW1` iv_where = |MATNR = { q( lv_matnr ) }| ).
    IF lt_maw1 IS INITIAL.
      add( EXPORTING iv_level = 'E' iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'RETAIL_DATA'
                     iv_text = |{ lv_show } has no retail data (MAW1).| CHANGING ct_find = ct_find ).
    ENDIF.
    DATA(lv_mvke) = count_of( iv_table = `MVKE` iv_where = |MATNR = { q( lv_matnr ) }| ).
    add( EXPORTING iv_level = COND #( WHEN lv_mvke = 0 THEN 'E' ELSE 'OK' ) iv_area = 'ARTICLE' iv_object = lv_show iv_check = 'SALES_VIEWS'
                   iv_text = |{ lv_show } (type { value_of( it_fv = lt_m iv_field = `MTART` ) }, category { lv_attyp }, merchandise category { lv_matkl }) | &&
                             |has { lv_mvke } sales view(s) (MVKE).|
                   iv_fix  = COND #( WHEN lv_mvke = 0 THEN `Add sales views for each assortment's distribution chain (MM42), or create it with them.` )
         CHANGING ct_find = ct_find ).

    " against each assortment: sales view of its distribution chain, listing procedure, categories
    LOOP AT it_asorts INTO DATA(lv_asort).
      DATA(lt_a) = row_of( iv_table = `WRS1` iv_where = |ASORT = { q( lv_asort ) }| ).
      CHECK lt_a IS NOT INITIAL.
      DATA(lv_vkorg) = value_of( it_fv = lt_a iv_field = `VKORG` ).
      DATA(lv_vtweg) = value_of( it_fv = lt_a iv_field = `VTWEG` ).
      DATA(lv_sotyp) = value_of( it_fv = lt_a iv_field = `SOTYP` ).
      DATA(lv_obj)   = |{ lv_show } in { lv_asort }|.
      DATA(lt_v) = row_of( iv_table = `MVKE` iv_where = |MATNR = { q( lv_matnr ) } AND VKORG = { q( lv_vkorg ) } AND VTWEG = { q( lv_vtweg ) }| ).
      IF lt_v IS INITIAL.
        add( EXPORTING iv_level = 'E' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'SALES_VIEW'
                       iv_text = |{ lv_show } has no sales view for { lv_asort }'s distribution chain { lv_vkorg }/{ lv_vtweg }: | &&
                                 |the listing stops with WM 028.|
                       iv_fix  = |MM42: add the sales view { lv_vkorg }/{ lv_vtweg }.| CHANGING ct_find = ct_find ).
        CONTINUE.
      ENDIF.
      " a distribution centre assortment uses the DC listing procedure, every other one the store procedure
      DATA(lv_field) = COND string( WHEN lv_sotyp = 'B' THEN `LSTVZ` ELSE `LSTFL` ).
      DATA(lv_proc)  = value_of( it_fv = lt_v iv_field = lv_field ).
      IF lv_proc IS INITIAL.
        lv_proc = value_of( it_fv = lt_maw1 iv_field = lv_field ).
      ENDIF.
      IF lv_proc IS INITIAL.
        add( EXPORTING iv_level = 'E' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'LISTING_PROCEDURE'
                       iv_text = |{ lv_show } has no listing procedure (MVKE/MAW1-{ lv_field }): the listing rejects it with WM 006 | &&
                                 |and writes nothing.|
                       iv_fix  = |MM42: set the listing procedure for { COND string( WHEN lv_sotyp = 'B' THEN `DCs` ELSE `stores` ) }.|
             CHANGING ct_find = ct_find ).
        CONTINUE.
      ENDIF.
      DATA(lt_lv) = row_of( iv_table = `TWLV` iv_where = |LSTFL = { q( lv_proc ) }| ).
      IF lt_lv IS INITIAL.
        add( EXPORTING iv_level = 'E' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'LISTING_PROCEDURE'
                       iv_text = |Listing procedure { lv_proc } of { lv_show } is not defined (TWLV).| CHANGING ct_find = ct_find ).
        CONTINUE.
      ENDIF.
      DATA(lv_steps) = |{ value_of( it_fv = lt_lv iv_field = `FOLGE1` ) }{ value_of( it_fv = lt_lv iv_field = `FOLGE2` ) }| &&
                       |{ value_of( it_fv = lt_lv iv_field = `FOLGE3` ) }{ value_of( it_fv = lt_lv iv_field = `FOLGE4` ) }|.
      IF value_of( it_fv = lt_lv iv_field = `LIST_ALL` ) = 'X'.
        add( EXPORTING iv_level = 'OK' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'LISTING_PROCEDURE'
                       iv_text = |Listing procedure { lv_proc } lists into every assortment passed (no checks).| CHANGING ct_find = ct_find ).
      ELSEIF lv_steps CA 'PK'.
        " both the profile step (P) and the classification step (K) look the article's merchandise
        " category up in the assortment (proven on S4: Z1 = P alone stops with WM 589)
        IF count_of( iv_table = `WRS6` iv_where = |ASORT = { q( lv_asort ) } AND MATKL = { q( lv_matkl ) }| ) = 0.
          add( EXPORTING iv_level = 'E' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'CLASSIFICATION'
                         iv_text = |Listing procedure { lv_proc } (checks '{ lv_steps }') looks up the merchandise category, and { lv_matkl } | &&
                                   |is not in assortment { lv_asort } (WRS6): the listing stops with WM 589.|
                         iv_fix  = |customizing_write(action: "retail_assortment", assortment: "{ lv_asort }", merchCats: ["{ lv_matkl }"]), or WSOA2.|
               CHANGING ct_find = ct_find ).
        ELSE.
          add( EXPORTING iv_level = 'OK' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'CLASSIFICATION'
                         iv_text = |Listing procedure { lv_proc } (checks '{ lv_steps }'): merchandise category { lv_matkl } is in { lv_asort }.| CHANGING ct_find = ct_find ).
        ENDIF.
      ELSE.
        add( EXPORTING iv_level = 'OK' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'LISTING_PROCEDURE'
                       iv_text = |Listing procedure { lv_proc } (checks '{ lv_steps }'), sales view { lv_vkorg }/{ lv_vtweg } present.| CHANGING ct_find = ct_find ).
      ENDIF.
      IF value_of( it_fv = lt_lv iv_field = `VKP_CHECK` ) = 'X'.
        add( EXPORTING iv_level = 'W' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'SALES_PRICE'
                       iv_text = |Listing procedure { lv_proc } checks for a sales price; without one the listing stops (WM 127).|
                       iv_fix  = `Create a sales price (VKP1) or use a procedure without the price check.` CHANGING ct_find = ct_find ).
      ENDIF.
      DATA(lv_listed) = count_of( iv_table = `WLK1` iv_where = |ARTNR = { q( lv_matnr ) } AND FILIA = { q( lv_asort ) }| ).
      IF lv_listed > 0.
        add( EXPORTING iv_level = 'I' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'LISTED'
                       iv_text = |{ lv_show } is already listed in { lv_asort } ({ lv_listed } listing condition(s)).| CHANGING ct_find = ct_find ).
        " a listing should also extend the article to the assortment's sites (MARC)
        DATA(lv_sites) = 0.
        DATA(lv_ext)   = 0.
        LOOP AT rows_of( iv_table = `WRSZ` iv_where = |ASORT = { q( lv_asort ) }| iv_max = 200 ) INTO DATA(lt_us).
          DATA(lv_ucust) = value_of( it_fv = lt_us iv_field = `LOCNR` ).
          DATA(lv_uwerks) = value_of( it_fv = row_of( iv_table = `WRF1` iv_where = |LOCNR = { q( lv_ucust ) }| ) iv_field = `LOCNR` ).
          DATA(lv_plant) = value_of( it_fv = row_of( iv_table = `T001W` iv_where = |KUNNR = { q( lv_ucust ) }| ) iv_field = `WERKS` ).
          CHECK lv_uwerks IS NOT INITIAL AND lv_plant IS NOT INITIAL.
          lv_sites += 1.
          IF count_of( iv_table = `MARC` iv_where = |MATNR = { q( lv_matnr ) } AND WERKS = { q( lv_plant ) }| ) > 0.
            lv_ext += 1.
          ENDIF.
        ENDLOOP.
        IF lv_sites > 0 AND lv_ext < lv_sites.
          add( EXPORTING iv_level = 'W' iv_area = 'LISTING' iv_object = lv_obj iv_check = 'SITE_SEGMENTS'
                         iv_text = |{ lv_show } is listed in { lv_asort } but has site data (MARC) for { lv_ext } of its { lv_sites } site(s): | &&
                                   |stock, replenishment and POS outbound need it.|
                         iv_fix  = `List again with segment determination, or extend the article to the sites (MM42 / BAPI_MATERIAL_MAINTAINDATA_RT plant data).`
               CHANGING ct_find = ct_find ).
        ENDIF.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.



  METHOD retail_assortment.
    CONSTANTS lc_fm TYPE string VALUE `BAPI_ASSORTMENT_MAINTAINDATA`.
    DATA: lt_plan  TYPE stringtab,
          lv_valid TYPE string.
    DATA(lv_asort) = to_upper( condense( is_req-assortment ) ).
    IF valid_key( iv_key = lv_asort iv_len = 10 ) = abap_false.
      rs_resp-status = 'error'.
      APPEND |retail_assortment stopped: '{ is_req-assortment }' is not an assortment number (1 to 10 letters, digits, - or _).| TO rs_resp-messages.
      RETURN.
    ENDIF.
    IF fm_exists( lc_fm ) = abap_false.
      rs_resp-status = 'error'.
      APPEND |retail_assortment stopped: SAP's { lc_fm } does not exist on this release.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    lv_valid = COND #( WHEN is_req-valid_from IS NOT INITIAL THEN is_req-valid_from ELSE sy-datum ).

    DATA(lt_head) = row_of( iv_table = `WRS1` iv_where = |ASORT = { q( lv_asort ) }| ).
    DATA(lv_new)  = xsdbool( lt_head IS INITIAL ).
    DATA(lv_vkorg) = COND string( WHEN lv_new = abap_true THEN to_upper( is_req-vkorg ) ELSE value_of( it_fv = lt_head iv_field = `VKORG` ) ).
    DATA(lv_vtweg) = COND string( WHEN lv_new = abap_true THEN to_upper( is_req-vtweg ) ELSE value_of( it_fv = lt_head iv_field = `VTWEG` ) ).
    DATA(lv_sotyp) = COND string( WHEN lv_new = abap_true THEN to_upper( is_req-sotyp ) ELSE value_of( it_fv = lt_head iv_field = `SOTYP` ) ).
    IF lv_new = abap_true.
      IF lv_vkorg IS INITIAL OR lv_vtweg IS INITIAL OR NOT lv_sotyp CO 'ABC' OR lv_sotyp IS INITIAL OR is_req-name IS INITIAL.
        rs_resp-status = 'error'.
        APPEND |retail_assortment stopped: { lv_asort } does not exist yet; to create it give name, sotyp (A store, B DC, C general), | &&
               |vkorg and vtweg.| TO rs_resp-messages.
        RETURN.
      ENDIF.
      IF count_of( iv_table = `TVKOV` iv_where = |VKORG = { q( lv_vkorg ) } AND VTWEG = { q( lv_vtweg ) }| ) = 0.
        rs_resp-status = 'error'.
        APPEND |retail_assortment stopped: the distribution chain { lv_vkorg }/{ lv_vtweg } is not defined (TVKOV).| TO rs_resp-messages.
        RETURN.
      ENDIF.
    ENDIF.

    DATA(lr_head)  = param_ref( iv_fm = lc_fm iv_param = `ASSORTMENT` ).
    DATA(lr_headx) = param_ref( iv_fm = lc_fm iv_param = `ASSORTMENTX` ).
    DATA(lr_mg)    = param_ref( iv_fm = lc_fm iv_param = `MATERIALGROUP` ).
    DATA(lr_mgx)   = param_ref( iv_fm = lc_fm iv_param = `MATERIALGROUPX` ).
    DATA(lr_txt)   = param_ref( iv_fm = lc_fm iv_param = `DESCRIPTION` ).
    DATA(lr_txtx)  = param_ref( iv_fm = lc_fm iv_param = `DESCRIPTIONX` ).
    DATA(lr_usr)   = param_ref( iv_fm = lc_fm iv_param = `ASSORTMENTUSERS` ).
    DATA(lr_usrx)  = param_ref( iv_fm = lc_fm iv_param = `ASSORTMENTUSERSX` ).
    DATA(lr_ret)   = param_ref( iv_fm = lc_fm iv_param = `RETURN` ).
    DATA(lv_fn)    = COND string( WHEN lv_new = abap_true THEN `009` ELSE `004` ).

    set( ir_line = lr_head iv_field = `FUNCTION` iv_value = lv_fn ).
    set( ir_line = lr_head iv_field = `ASSORTMENT` iv_value = lv_asort ).
    IF lv_new = abap_true.
      set( ir_line = lr_head iv_field = `STATUS` iv_value = '1' ).
      set( ir_line = lr_head iv_field = `CREATELISTCOND` iv_value = 'X' ).
      set( ir_line = lr_head iv_field = `ID_SUBSEQL` iv_value = '1' ).
      set( ir_line = lr_head iv_field = `SALESORG` iv_value = lv_vkorg ).
      set( ir_line = lr_head iv_field = `DISTR_CHAN` iv_value = lv_vtweg ).
      set( ir_line = lr_head iv_field = `VALID_FROM` iv_value = lv_valid ).
      set( ir_line = lr_head iv_field = `VALID_TO` iv_value = '99991231' ).
      set( ir_line = lr_head iv_field = `ASTMT_CAT` iv_value = lv_sotyp ).
      APPEND |Assortment { lv_asort } "{ is_req-name }": type { lv_sotyp }, distribution chain { lv_vkorg }/{ lv_vtweg }, valid from { lv_valid }| TO lt_plan.
    ENDIF.
    lr_headx = x_line( ir_line = lr_head ir_xtable = lr_headx ).

    " name
    DATA(lv_cur_name) = value_of( it_fv = row_of( iv_table = `WRST` iv_where = |ASORT = { q( lv_asort ) } AND SPRAS = { q( CONV string( sy-langu ) ) }| )
                                  iv_field = `NAME1` ).
    IF is_req-name IS NOT INITIAL AND is_req-name <> lv_cur_name.
      DATA(lr_t) = new_line( lr_txt ).
      set( ir_line = lr_t iv_field = `FUNCTION` iv_value = COND string( WHEN lv_cur_name IS INITIAL THEN `009` ELSE `004` ) ).
      set( ir_line = lr_t iv_field = `ASSORTMENT` iv_value = lv_asort ).
      set( ir_line = lr_t iv_field = `LANGU` iv_value = sy-langu ).
      set( ir_line = lr_t iv_field = `ASSORT_DESC` iv_value = is_req-name ).
      append( ir_table = lr_txt ir_line = lr_t ).
      append( ir_table = lr_txtx ir_line = x_line( ir_line = lr_t ir_xtable = lr_txtx ) ).
      IF lv_new = abap_false.
        APPEND |Name "{ is_req-name }" (was "{ lv_cur_name }")| TO lt_plan.
      ENDIF.
    ENDIF.

    " merchandise categories (WRS6): the given ones and those of a reference assortment, with its grades
    DATA(lt_mc_in) = split_list( is_req-merch_cats ).
    DATA lt_mc_done TYPE stringtab.
    IF is_req-ref_assortment IS NOT INITIAL.
      DATA(lv_refa) = to_upper( condense( is_req-ref_assortment ) ).
      IF count_of( iv_table = `WRS1` iv_where = |ASORT = { q( lv_refa ) }| ) = 0.
        rs_resp-status = 'error'.
        APPEND |retail_assortment stopped: reference assortment { lv_refa } does not exist (WRS1).| TO rs_resp-messages.
        RETURN.
      ENDIF.
      LOOP AT rows_of( iv_table = `WRS6` iv_where = |ASORT = { q( lv_refa ) }| iv_max = 5000 ) INTO DATA(lt_r6).
        DATA(lv_r6) = |{ value_of( it_fv = lt_r6 iv_field = `MATKL` ) }:{ value_of( it_fv = lt_r6 iv_field = `SSTUF` ) }|.
        IF NOT line_exists( lt_mc_in[ table_line = lv_r6 ] ).
          APPEND lv_r6 TO lt_mc_in.
        ENDIF.
      ENDLOOP.
    ENDIF.
    LOOP AT lt_mc_in INTO DATA(lv_mc_in).
      SPLIT lv_mc_in AT ':' INTO DATA(lv_mc) DATA(lv_grade).
      lv_mc = to_upper( lv_mc ).
      IF lv_grade IS INITIAL.
        lv_grade = `1`.
      ENDIF.
      IF count_of( iv_table = `T023` iv_where = |MATKL = { q( lv_mc ) }| ) = 0.
        rs_resp-status = 'error'.
        APPEND |retail_assortment stopped: merchandise category { lv_mc } does not exist (T023); create it first (retail_merchcat).| TO rs_resp-messages.
        RETURN.
      ENDIF.
      IF line_exists( lt_mc_done[ table_line = lv_mc ] ).
        CONTINUE.
      ENDIF.
      APPEND lv_mc TO lt_mc_done.
      IF count_of( iv_table = `WRS6` iv_where = |ASORT = { q( lv_asort ) } AND MATKL = { q( lv_mc ) }| ) > 0.
        APPEND |Merchandise category { lv_mc }: already in the assortment| TO rs_resp-messages.
        CONTINUE.
      ENDIF.
      DATA(lr_m) = new_line( lr_mg ).
      set( ir_line = lr_m iv_field = `FUNCTION` iv_value = `009` ).
      set( ir_line = lr_m iv_field = `ASSORTMENT` iv_value = lv_asort ).
      set( ir_line = lr_m iv_field = `MATL_GROUP` iv_value = lv_mc ).
      set( ir_line = lr_m iv_field = `ASSORT_LEV` iv_value = lv_grade ).
      append( ir_table = lr_mg ir_line = lr_m ).
      append( ir_table = lr_mgx ir_line = x_line( ir_line = lr_m ir_xtable = lr_mgx ) ).
      APPEND |Merchandise category { lv_mc } at assortment grade { lv_grade } (WRS6)| TO lt_plan.
    ENDLOOP.

    " users (WRSZ): the next sequence number after the existing ones
    DATA(lv_seq) = 0.
    LOOP AT rows_of( iv_table = `WRSZ` iv_where = |ASORT = { q( lv_asort ) }| iv_max = 9999 ) INTO DATA(lt_u).
      DATA(lv_n) = CONV i( value_of( it_fv = lt_u iv_field = `LFDNR` ) ).
      lv_seq = nmax( val1 = lv_seq val2 = lv_n ).
    ENDLOOP.
    LOOP AT split_list( is_req-users ) INTO DATA(lv_user).
      DATA(lt_w) = row_of( iv_table = `T001W` iv_where = |WERKS = { q( lv_user ) }| ).
      DATA(lv_kunnr) = value_of( it_fv = lt_w iv_field = `KUNNR` ).
      IF lt_w IS INITIAL OR lv_kunnr IS INITIAL.
        rs_resp-status = 'error'.
        APPEND |retail_assortment stopped: { lv_user } is not a retail site with a customer (T001W-KUNNR).| TO rs_resp-messages.
        RETURN.
      ENDIF.
      IF count_of( iv_table = `WRSZ` iv_where = |ASORT = { q( lv_asort ) } AND LOCNR = { q( lv_kunnr ) }| ) > 0.
        APPEND |User { lv_user }: already assigned| TO rs_resp-messages.
        CONTINUE.
      ENDIF.
      lv_seq += 1.
      DATA(lv_sonut) = COND string( WHEN value_of( it_fv = lt_w iv_field = `VLFKZ` ) = 'B' THEN `B` ELSE `A` ).
      DATA(lr_u) = new_line( lr_usr ).
      set( ir_line = lr_u iv_field = `FUNCTION` iv_value = `009` ).
      set( ir_line = lr_u iv_field = `ASSORTMENT` iv_value = lv_asort ).
      set( ir_line = lr_u iv_field = `SEQNUMBER` iv_value = lv_seq ).
      set( ir_line = lr_u iv_field = `CUSTOMER_SITE` iv_value = lv_kunnr ).
      set( ir_line = lr_u iv_field = `SALESORG` iv_value = lv_vkorg ).
      set( ir_line = lr_u iv_field = `DISTR_CHAN` iv_value = lv_vtweg ).
      set( ir_line = lr_u iv_field = `DIVISION` iv_value = `00` ).
      set( ir_line = lr_u iv_field = `ASTMTUSERC` iv_value = lv_sonut ).
      set( ir_line = lr_u iv_field = `VALID_FROM` iv_value = lv_valid ).
      set( ir_line = lr_u iv_field = `VALID_TO` iv_value = '99991231' ).
      append( ir_table = lr_usr ir_line = lr_u ).
      append( ir_table = lr_usrx ir_line = x_line( ir_line = lr_u ir_xtable = lr_usrx ) ).
      APPEND |User { lv_user } (customer { lv_kunnr }, { COND string( WHEN lv_sonut = 'B' THEN `DC` ELSE `store` ) }) from { lv_valid } (WRSZ { lv_seq })| TO lt_plan.
    ENDLOOP.

    IF lt_plan IS INITIAL.
      rs_resp-status = 'ok'.
      APPEND |Assortment { lv_asort }: nothing to change.| TO rs_resp-messages.
      rs_resp-data_json = to_json( VALUE ty_written( object = lv_asort result = `unchanged` ) ).
      RETURN.
    ENDIF.

    " SAP validates on every call: a dry run calls the BAPI and rolls back
    DATA(lv_rc) = call_fm( EXPORTING iv_fm = lc_fm
                                     it_par = VALUE #( ( name = `ASSORTMENT`       kind = abap_func_exporting ref = lr_head )
                                                       ( name = `ASSORTMENTX`      kind = abap_func_exporting ref = lr_headx )
                                                       ( name = `RETURN`           kind = abap_func_importing ref = lr_ret )
                                                       ( name = `MATERIALGROUP`    kind = abap_func_tables    ref = lr_mg )
                                                       ( name = `MATERIALGROUPX`   kind = abap_func_tables    ref = lr_mgx )
                                                       ( name = `DESCRIPTION`      kind = abap_func_tables    ref = lr_txt )
                                                       ( name = `DESCRIPTIONX`     kind = abap_func_tables    ref = lr_txtx )
                                                       ( name = `ASSORTMENTUSERS`  kind = abap_func_tables    ref = lr_usr )
                                                       ( name = `ASSORTMENTUSERSX` kind = abap_func_tables    ref = lr_usrx ) )
                           CHANGING ct_messages = rs_resp-messages ).
    DATA(lv_errors) = return_messages( EXPORTING ir_return = lr_ret CHANGING ct_messages = rs_resp-messages ).
    DATA(lv_ok) = xsdbool( lv_rc = 0 AND lv_errors = 0 ).
    bapi_end( xsdbool( lv_ok = abap_true AND is_req-commit = abap_true ) ).

    DATA(ls_w) = VALUE ty_written( object = lv_asort planned = lt_plan ).
    IF lv_ok = abap_false.
      rs_resp-status = 'error'.
      ls_w-result = `rejected by SAP; nothing was written`.
    ELSEIF is_req-commit = abap_false.
      ls_w-result = `dry run: SAP accepts it; rolled back`.
    ELSE.
      ls_w-result = |written: WRS1 { count_of( iv_table = `WRS1` iv_where = |ASORT = { q( lv_asort ) }| ) }, | &&
                    |WRS6 { count_of( iv_table = `WRS6` iv_where = |ASORT = { q( lv_asort ) }| ) }, | &&
                    |WRSZ { count_of( iv_table = `WRSZ` iv_where = |ASORT = { q( lv_asort ) }| ) } row(s) now|.
    ENDIF.
    rs_resp-data_json = to_json( ls_w ).
    IF rs_resp-status IS INITIAL.
      rs_resp-status = 'ok'.
    ENDIF.
  ENDMETHOD.



  METHOD retail_merchcat.
    " MERCHANDISE_GROUP_MODIFY (WG21's function) reads its TABLES header lines, which a class
    " cannot fill, so the category goes in as SAP's ALE inbound does it: the class of type 026
    " (CLMA_CLASS_CREATE, merchandise category flag WWSKZ 1, committed at once), then
    " MERCHANDISE_GROUP_MODIFY_ALE for T023/T023T with change documents; that function commits.
    CONSTANTS lc_fm TYPE string VALUE `MERCHANDISE_GROUP_MODIFY_ALE`.
    DATA lt_plan TYPE stringtab.
    DATA(lv_new) = to_upper( condense( is_req-matkl ) ).
    DATA(lv_ref) = to_upper( condense( is_req-ref_matkl ) ).
    IF valid_key( iv_key = lv_new iv_len = 9 ) = abap_false OR valid_key( iv_key = lv_ref iv_len = 9 ) = abap_false
    OR lv_new = lv_ref OR is_req-name IS INITIAL.
      rs_resp-status = 'error'.
      APPEND `retail_merchcat stopped: give matkl (new, up to 9 characters), ref_matkl (an existing category) and name.` TO rs_resp-messages.
      RETURN.
    ENDIF.
    IF fm_exists( lc_fm ) = abap_false OR fm_exists( `CLMA_CLASS_CREATE` ) = abap_false.
      rs_resp-status = 'error'.
      APPEND |retail_merchcat stopped: SAP's { lc_fm } or CLMA_CLASS_CREATE does not exist on this release.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    DATA(ls_w) = VALUE ty_written( object = lv_new ).
    DATA(lv_has_t023) = xsdbool( count_of( iv_table = `T023` iv_where = |MATKL = { q( lv_new ) }| ) > 0 ).
    DATA(lv_has_cls)  = xsdbool( count_of( iv_table = `KLAH` iv_where = |KLART = '026' AND CLASS = { q( lv_new ) }| ) > 0 ).
    IF lv_has_t023 = abap_true AND lv_has_cls = abap_true.
      APPEND |Merchandise category { lv_new } exists already with its class of type 026; nothing was done.| TO rs_resp-messages.
      ls_w-result = `exists`.
      rs_resp-status = 'ok'.
      rs_resp-data_json = to_json( ls_w ).
      RETURN.
    ENDIF.
    DATA(lt_ref_cls) = row_of( iv_table = `KLAH` iv_where = |KLART = '026' AND CLASS = { q( lv_ref ) }| ).
    IF lt_ref_cls IS INITIAL.
      rs_resp-status = 'error'.
      APPEND |retail_merchcat stopped: reference { lv_ref } is no merchandise category with a class of type 026.| TO rs_resp-messages.
      RETURN.
    ENDIF.

    DATA(lr_t023)  = param_ref( iv_fm = lc_fm iv_param = `PI_T023` ).
    DATA(lr_t023t) = param_ref( iv_fm = lc_fm iv_param = `PI_T_T023T` ).
    DATA(lr_upd)   = param_ref( iv_fm = lc_fm iv_param = `PI_UPDATE` ).
    FIELD-SYMBOLS: <tab> TYPE STANDARD TABLE,
                   <row> TYPE any.
    ASSIGN lr_t023->* TO <row>.
    DATA(lv_where) = |MATKL = { q( lv_ref ) }|.
    SELECT SINGLE * FROM (`T023`) WHERE (lv_where) INTO @<row>.
    IF sy-subrc <> 0.
      rs_resp-status = 'error'.
      APPEND |retail_merchcat stopped: reference merchandise category { lv_ref } does not exist (T023).| TO rs_resp-messages.
      RETURN.
    ENDIF.
    set( ir_line = lr_t023 iv_field = `MATKL` iv_value = lv_new ).
    set( ir_line = lr_t023 iv_field = `WWGDA` iv_value = `` ).   " the reference's category article is its own
    set( ir_line = lr_t023 iv_field = `WWGPA` iv_value = `` ).
    DATA lv_ts TYPE timestampl.
    GET TIME STAMP FIELD lv_ts.
    set( ir_line = lr_t023 iv_field = `LAST_CHANGED_AT` iv_value = lv_ts ).
    IF lv_has_t023 = abap_false.
      APPEND |T023 { lv_new } from { lv_ref }: division { get( ir_line = lr_t023 iv_field = `SPART` ) }, | &&
             |valuation class { get( ir_line = lr_t023 iv_field = `BKLAS` ) }, weight unit { get( ir_line = lr_t023 iv_field = `GEWEI` ) }| TO lt_plan.
    ENDIF.
    " a name in the logon language and in every language the reference has
    DATA(lt_langs) = VALUE stringtab( ( CONV string( sy-langu ) ) ).
    LOOP AT rows_of( iv_table = `T023T` iv_where = |MATKL = { q( lv_ref ) }| ) INTO DATA(lt_rt).
      DATA(lv_l) = value_of( it_fv = lt_rt iv_field = `SPRAS` ).
      IF NOT line_exists( lt_langs[ table_line = lv_l ] ).
        APPEND lv_l TO lt_langs.
      ENDIF.
    ENDLOOP.
    LOOP AT lt_langs INTO lv_l.
      DATA(lr_tl) = new_line( lr_t023t ).
      set( ir_line = lr_tl iv_field = `MANDT` iv_value = sy-mandt ).
      set( ir_line = lr_tl iv_field = `SPRAS` iv_value = lv_l ).
      set( ir_line = lr_tl iv_field = `MATKL` iv_value = lv_new ).
      set( ir_line = lr_tl iv_field = `WGBEZ` iv_value = is_req-name ).
      set( ir_line = lr_tl iv_field = `WGBEZ60` iv_value = is_req-name ).
      append( ir_table = lr_t023t ir_line = lr_tl ).
    ENDLOOP.
    APPEND |T023T "{ is_req-name }" in { concat_lines_of( table = lt_langs sep = `, ` ) }| TO lt_plan.
    IF lv_has_cls = abap_false.
      APPEND |Class { lv_new } of type 026 with the merchandise category flag (WWSKZ 1), as the reference's class| TO lt_plan.
    ENDIF.
    ls_w-planned = lt_plan.

    IF is_req-commit = abap_false.
      ls_w-result = `dry run: planned only (SAP's merchandise category function commits itself, so it is not called)`.
      rs_resp-status = 'ok'.
      rs_resp-data_json = to_json( ls_w ).
      RETURN.
    ENDIF.

    IF lv_has_cls = abap_false.
      DATA(lr_cname) = param_ref( iv_fm = `CLMA_CLASS_CREATE` iv_param = `CLASSNAME` ).
      DATA(lr_ctype) = param_ref( iv_fm = `CLMA_CLASS_CREATE` iv_param = `CLASSTYPE` ).
      DATA(lr_cdesc) = param_ref( iv_fm = `CLMA_CLASS_CREATE` iv_param = `CLASS_DESCRIPTION` ).
      DATA(lr_cwwsk) = param_ref( iv_fm = `CLMA_CLASS_CREATE` iv_param = `WWSKZ` ).
      DATA(lr_cfeat) = param_ref( iv_fm = `CLMA_CLASS_CREATE` iv_param = `TFEATURES` ).
      ASSIGN lr_cname->* TO FIELD-SYMBOL(<cname>). <cname> = lv_new.
      ASSIGN lr_ctype->* TO FIELD-SYMBOL(<ctype>). <ctype> = '026'.
      ASSIGN lr_cdesc->* TO FIELD-SYMBOL(<cdesc>). <cdesc> = is_req-name.
      ASSIGN lr_cwwsk->* TO FIELD-SYMBOL(<cwwsk>). <cwwsk> = value_of( it_fv = lt_ref_cls iv_field = `WWSKZ` ).
      DATA(lv_crc) = call_fm( EXPORTING iv_fm = `CLMA_CLASS_CREATE`
                                        it_par = VALUE #( ( name = `CLASSNAME`         kind = abap_func_exporting ref = lr_cname )
                                                          ( name = `CLASSTYPE`         kind = abap_func_exporting ref = lr_ctype )
                                                          ( name = `CLASS_DESCRIPTION` kind = abap_func_exporting ref = lr_cdesc )
                                                          ( name = `WWSKZ`             kind = abap_func_exporting ref = lr_cwwsk )
                                                          ( name = `TFEATURES`         kind = abap_func_tables    ref = lr_cfeat ) )
                              CHANGING ct_messages = rs_resp-messages ).
      IF lv_crc <> 0.
        ROLLBACK WORK.
        rs_resp-status = 'error'.
        APPEND |CLMA_CLASS_CREATE ended with exception { lv_crc }; nothing was written.| TO rs_resp-messages.
        ls_w-result = `rejected by SAP; nothing was written`.
        rs_resp-data_json = to_json( ls_w ).
        RETURN.
      ENDIF.
      " book the class now, as WG21 does: the next function reads classes in the same function
      " group and would replace the class the commit is to save
      COMMIT WORK AND WAIT.
    ENDIF.

    ASSIGN lr_upd->* TO FIELD-SYMBOL(<upd>).
    <upd> = '009'.
    DATA(lv_rc) = call_fm( EXPORTING iv_fm = lc_fm
                                     it_par = VALUE #( ( name = `PI_UPDATE`  kind = abap_func_exporting ref = lr_upd )
                                                       ( name = `PI_T023`    kind = abap_func_exporting ref = lr_t023 )
                                                       ( name = `PI_T_T023T` kind = abap_func_tables    ref = lr_t023t ) )
                           CHANGING ct_messages = rs_resp-messages ).
    IF lv_rc <> 0.
      ROLLBACK WORK.
      APPEND |{ lc_fm } ended with exception { lv_rc }; rolled back.| TO rs_resp-messages.
    ENDIF.
    DATA(lv_t023) = count_of( iv_table = `T023` iv_where = |MATKL = { q( lv_new ) }| ).
    DATA(lt_cls)  = row_of( iv_table = `KLAH` iv_where = |KLART = '026' AND CLASS = { q( lv_new ) }| ).
    ls_w-result = |T023 { lv_t023 }, T023T { count_of( iv_table = `T023T` iv_where = |MATKL = { q( lv_new ) }| ) }, | &&
                  |class 026 { COND string( WHEN lt_cls IS INITIAL THEN `missing` ELSE |{ value_of( it_fv = lt_cls iv_field = `CLINT` ) } (WWSKZ { value_of( it_fv = lt_cls iv_field = `WWSKZ` ) })| ) }|.
    IF lv_t023 = 0 OR lt_cls IS INITIAL.
      rs_resp-status = 'error'.
    ENDIF.
    rs_resp-data_json = to_json( ls_w ).
    IF rs_resp-status IS INITIAL.
      rs_resp-status = 'ok'.
    ENDIF.
  ENDMETHOD.



  METHOD retail_article.
    CONSTANTS lc_fm TYPE string VALUE `BAPI_MATERIAL_MAINTAINDATA_RT`.
    DATA: lt_plan TYPE stringtab,
          lv_new  TYPE string.
    IF fm_exists( lc_fm ) = abap_false.
      rs_resp-status = 'error'.
      APPEND |retail_article stopped: SAP's { lc_fm } does not exist on this release.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    DATA(lv_ref) = matnr_in( to_upper( condense( is_req-ref_article ) ) ).
    DATA(lt_mara) = row_of( iv_table = `MARA` iv_where = |MATNR = { q( lv_ref ) }| ).
    IF lt_mara IS INITIAL OR is_req-name IS INITIAL.
      rs_resp-status = 'error'.
      APPEND |retail_article stopped: give ref_article (an existing retail article) and name.| TO rs_resp-messages.
      IF lt_mara IS INITIAL.
        APPEND |Article { is_req-ref_article } does not exist (MARA).| TO rs_resp-messages.
      ENDIF.
      RETURN.
    ENDIF.
    DATA(lv_attyp) = value_of( it_fv = lt_mara iv_field = `ATTYP` ).
    DATA(lv_mtart) = value_of( it_fv = lt_mara iv_field = `MTART` ).
    DATA(lv_meins) = value_of( it_fv = lt_mara iv_field = `MEINS` ).
    IF lv_attyp IS INITIAL.
      rs_resp-status = 'error'.
      APPEND |retail_article stopped: reference { is_req-ref_article } is a material without article category (MARA-ATTYP), not a retail article.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    DATA(lv_matkl) = COND string( WHEN is_req-matkl IS NOT INITIAL THEN to_upper( is_req-matkl ) ELSE value_of( it_fv = lt_mara iv_field = `MATKL` ) ).
    IF count_of( iv_table = `T023` iv_where = |MATKL = { q( lv_matkl ) }| ) = 0.
      rs_resp-status = 'error'.
      APPEND |retail_article stopped: merchandise category { lv_matkl } does not exist (T023).| TO rs_resp-messages.
      RETURN.
    ENDIF.
    IF count_of( iv_table = `KLAH` iv_where = |KLART = '026' AND CLASS = { q( lv_matkl ) }| ) = 0.
      rs_resp-status = 'error'.
      APPEND |retail_article stopped: merchandise category { lv_matkl } has no class of type 026, so the article could not be classified.| TO rs_resp-messages.
      RETURN.
    ENDIF.
    DATA(lv_ean) = condense( is_req-ean ).
    IF lv_ean IS NOT INITIAL.
      DATA(lt_owner) = row_of( iv_table = `MEAN` iv_where = |EAN11 = { q( lv_ean ) }| ).
      IF lt_owner IS NOT INITIAL.
        rs_resp-status = 'error'.
        APPEND |retail_article stopped: EAN { lv_ean } belongs to article { matnr_out( value_of( it_fv = lt_owner iv_field = `MATNR` ) ) } already.| TO rs_resp-messages.
        RETURN.
      ENDIF.
    ENDIF.

    " the number: given, else the next internal number of the article type
    IF is_req-article IS NOT INITIAL.
      lv_new = matnr_in( to_upper( condense( is_req-article ) ) ).
      IF count_of( iv_table = `MARA` iv_where = |MATNR = { q( lv_new ) }| ) > 0.
        APPEND |Article { matnr_out( lv_new ) } exists already; nothing was done.| TO rs_resp-messages.
        rs_resp-status = 'ok'.
        rs_resp-data_json = to_json( VALUE ty_written( object = matnr_out( lv_new ) result = `exists` ) ).
        RETURN.
      ENDIF.
    ELSE.
      DATA(lr_num) = param_ref( iv_fm = `BAPI_MATERIAL_GETINTNUMBERRET` iv_param = `MATERIAL_NUMBER` ).
      DATA(lr_nret) = param_ref( iv_fm = `BAPI_MATERIAL_GETINTNUMBERRET` iv_param = `RETURN` ).
      DATA(lr_ntype) = param_ref( iv_fm = `BAPI_MATERIAL_GETINTNUMBERRET` iv_param = `MATERIAL_TYPE` ).
      DATA(lr_ncat)  = param_ref( iv_fm = `BAPI_MATERIAL_GETINTNUMBERRET` iv_param = `MATERIAL_CATEGORY` ).
      ASSIGN lr_ntype->* TO FIELD-SYMBOL(<ntype>).
      <ntype> = lv_mtart.
      ASSIGN lr_ncat->* TO FIELD-SYMBOL(<ncat>).
      <ncat> = lv_attyp.
      call_fm( EXPORTING iv_fm = `BAPI_MATERIAL_GETINTNUMBERRET`
                         it_par = VALUE #( ( name = `MATERIAL_TYPE`     kind = abap_func_exporting ref = lr_ntype )
                                           ( name = `MATERIAL_CATEGORY` kind = abap_func_exporting ref = lr_ncat )
                                           ( name = `RETURN`            kind = abap_func_importing ref = lr_nret )
                                           ( name = `MATERIAL_NUMBER`   kind = abap_func_tables    ref = lr_num ) )
               CHANGING ct_messages = rs_resp-messages ).
      FIELD-SYMBOLS <nums> TYPE STANDARD TABLE.
      ASSIGN lr_num->* TO <nums>.
      LOOP AT <nums> ASSIGNING FIELD-SYMBOL(<num>).
        ASSIGN COMPONENT `MATERIAL` OF STRUCTURE <num> TO FIELD-SYMBOL(<nv>).
        IF sy-subrc = 0 AND <nv> IS NOT INITIAL.
          lv_new = <nv>.
        ENDIF.
        EXIT.
      ENDLOOP.
      IF lv_new IS INITIAL.
        return_messages( EXPORTING ir_return = lr_nret CHANGING ct_messages = rs_resp-messages ).
        rs_resp-status = 'error'.
        APPEND |retail_article stopped: no internal number for article type { lv_mtart } (BAPI_MATERIAL_GETINTNUMBERRET); give article.| TO rs_resp-messages.
        RETURN.
      ENDIF.
      APPEND |Number { matnr_out( lv_new ) } from the internal number range of type { lv_mtart }| TO lt_plan.
    ENDIF.

    DATA(lr_head) = param_ref( iv_fm = lc_fm iv_param = `HEADDATA` ).
    DATA(lr_ret)  = param_ref( iv_fm = lc_fm iv_param = `RETURN` ).
    DATA(lr_cli)  = param_ref( iv_fm = lc_fm iv_param = `CLIENTDATA` ).
    DATA(lr_clix) = param_ref( iv_fm = lc_fm iv_param = `CLIENTDATAX` ).
    DATA(lr_add)  = param_ref( iv_fm = lc_fm iv_param = `ADDNLCLIENTDATA` ).
    DATA(lr_addx) = param_ref( iv_fm = lc_fm iv_param = `ADDNLCLIENTDATAX` ).
    DATA(lr_desc) = param_ref( iv_fm = lc_fm iv_param = `MATERIALDESCRIPTION` ).
    DATA(lr_uom)  = param_ref( iv_fm = lc_fm iv_param = `UNITSOFMEASURE` ).
    DATA(lr_uomx) = param_ref( iv_fm = lc_fm iv_param = `UNITSOFMEASUREX` ).
    DATA(lr_ean)  = param_ref( iv_fm = lc_fm iv_param = `INTERNATIONALARTNOS` ).
    DATA(lr_sal)  = param_ref( iv_fm = lc_fm iv_param = `SALESDATA` ).
    DATA(lr_salx) = param_ref( iv_fm = lc_fm iv_param = `SALESDATAX` ).
    DATA(lr_tax)  = param_ref( iv_fm = lc_fm iv_param = `TAXCLASSIFICATIONS` ).
    DATA(lt_skip) = VALUE stringtab( ( `MSGFN` ) ( `MATNR` ) ( `MATNR18` ) ( `MATNR40` ) ( `EAN11` ) ( `NUMTP` ) ( `MATKL` )
                                     ( `ERSDA` ) ( `ERNAM` ) ( `LAEDA` ) ( `AENAM` ) ( `LVORM` ) ( `VPSTA` ) ( `PSTAT` ) ).

    set( ir_line = lr_head iv_field = `FUNCTION` iv_value = `004` ).
    set( ir_line = lr_head iv_field = `MATERIAL` iv_value = lv_new ).
    set( ir_line = lr_head iv_field = `MATL_TYPE` iv_value = lv_mtart ).
    set( ir_line = lr_head iv_field = `MATL_GROUP` iv_value = lv_matkl ).
    set( ir_line = lr_head iv_field = `MATL_CAT` iv_value = lv_attyp ).
    set( ir_line = lr_head iv_field = `BASIC_VIEW` iv_value = 'X' ).
    set( ir_line = lr_head iv_field = `NO_APPL_LOG` iv_value = 'X' ).
    APPEND |Basic data from { matnr_out( lv_ref ) }: type { lv_mtart }, category { lv_attyp }, merchandise category { lv_matkl }, base unit { lv_meins }| TO lt_plan.

    " client data (MARA) and retail data (MAW1), field by field through the data elements
    DATA(lr_c) = new_line( lr_cli ).
    copy_by_roll( it_src = lt_mara iv_src_table = `MARA` ir_line = lr_c it_skip = lt_skip ).
    set( ir_line = lr_c iv_field = `FUNCTION` iv_value = `004` ).
    set( ir_line = lr_c iv_field = `MATERIAL` iv_value = lv_new ).
    append( ir_table = lr_cli ir_line = lr_c ).
    append( ir_table = lr_clix ir_line = x_line( ir_line = lr_c ir_xtable = lr_clix ) ).
    DATA(lt_maw1) = row_of( iv_table = `MAW1` iv_where = |MATNR = { q( lv_ref ) }| ).
    IF lt_maw1 IS NOT INITIAL.
      DATA(lr_a) = new_line( lr_add ).
      copy_by_roll( it_src = lt_maw1 iv_src_table = `MAW1` ir_line = lr_a it_skip = lt_skip ).
      set( ir_line = lr_a iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_a iv_field = `MATERIAL` iv_value = lv_new ).
      append( ir_table = lr_add ir_line = lr_a ).
      append( ir_table = lr_addx ir_line = x_line( ir_line = lr_a ir_xtable = lr_addx ) ).
      APPEND |Retail data (MAW1) from the reference: loading group { value_of( it_fv = lt_maw1 iv_field = `WLADG` ) }, | &&
             |listing procedures { value_of( it_fv = lt_maw1 iv_field = `LSTFL` ) }/{ value_of( it_fv = lt_maw1 iv_field = `LSTVZ` ) }| TO lt_plan.
    ENDIF.

    " name in every language of the reference
    DATA(lv_langs) = ``.
    LOOP AT rows_of( iv_table = `MAKT` iv_where = |MATNR = { q( lv_ref ) }| ) INTO DATA(lt_mk).
      DATA(lr_d) = new_line( lr_desc ).
      set( ir_line = lr_d iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_d iv_field = `MATERIAL` iv_value = lv_new ).
      set( ir_line = lr_d iv_field = `LANGU` iv_value = value_of( it_fv = lt_mk iv_field = `SPRAS` ) ).
      set( ir_line = lr_d iv_field = `MATL_DESC` iv_value = is_req-name ).
      append( ir_table = lr_desc ir_line = lr_d ).
      lv_langs = |{ lv_langs }{ value_of( it_fv = lt_mk iv_field = `SPRAS` ) }|.
    ENDLOOP.
    IF lv_langs IS INITIAL.
      DATA(lr_d1) = new_line( lr_desc ).
      set( ir_line = lr_d1 iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_d1 iv_field = `MATERIAL` iv_value = lv_new ).
      set( ir_line = lr_d1 iv_field = `LANGU` iv_value = sy-langu ).
      set( ir_line = lr_d1 iv_field = `MATL_DESC` iv_value = is_req-name ).
      append( ir_table = lr_desc ir_line = lr_d1 ).
      lv_langs = sy-langu.
    ENDIF.
    APPEND |Name "{ is_req-name }" (languages { lv_langs })| TO lt_plan.

    " units of measure; the EAN only on the base unit, and only the new one
    DATA(lv_numtp) = value_of( it_fv = lt_mara iv_field = `NUMTP` ).
    IF lv_numtp IS INITIAL.
      lv_numtp = `HE`.
    ENDIF.
    DATA(lv_units) = ``.
    LOOP AT rows_of( iv_table = `MARM` iv_where = |MATNR = { q( lv_ref ) }| ) INTO DATA(lt_mm).
      DATA(lr_u) = new_line( lr_uom ).
      copy_by_roll( it_src = lt_mm iv_src_table = `MARM` ir_line = lr_u it_skip = lt_skip ).
      set( ir_line = lr_u iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_u iv_field = `MATERIAL` iv_value = lv_new ).
      DATA(lv_unit) = value_of( it_fv = lt_mm iv_field = `MEINH` ).
      set( ir_line = lr_u iv_field = `ALT_UNIT` iv_value = lv_unit ).
      set( ir_line = lr_u iv_field = `NUMERATOR` iv_value = value_of( it_fv = lt_mm iv_field = `UMREZ` ) ).
      set( ir_line = lr_u iv_field = `DENOMINATR` iv_value = value_of( it_fv = lt_mm iv_field = `UMREN` ) ).
      IF lv_unit = lv_meins AND lv_ean IS NOT INITIAL.
        set( ir_line = lr_u iv_field = `EAN_UPC` iv_value = lv_ean ).
        set( ir_line = lr_u iv_field = `EAN_CAT` iv_value = lv_numtp ).
      ENDIF.
      append( ir_table = lr_uom ir_line = lr_u ).
      append( ir_table = lr_uomx ir_line = x_line( ir_line = lr_u ir_xtable = lr_uomx ) ).
      lv_units = |{ lv_units } { lv_unit }|.
    ENDLOOP.
    APPEND |Units of measure from the reference:{ lv_units }| TO lt_plan.
    IF lv_ean IS NOT INITIAL.
      DATA(lr_e) = new_line( lr_ean ).
      set( ir_line = lr_e iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_e iv_field = `MATERIAL` iv_value = lv_new ).
      set( ir_line = lr_e iv_field = `UNIT` iv_value = lv_meins ).
      set( ir_line = lr_e iv_field = `EAN_UPC` iv_value = lv_ean ).
      set( ir_line = lr_e iv_field = `EAN_CAT` iv_value = lv_numtp ).
      append( ir_table = lr_ean ir_line = lr_e ).
      APPEND |Main EAN { lv_ean } (category { lv_numtp }) on { lv_meins }| TO lt_plan.
    ELSE.
      APPEND `No EAN (the reference's EANs are not copied: an EAN belongs to one article)` TO lt_plan.
    ENDIF.

    " sales views (MVKE)
    DATA(lv_areas) = ``.
    LOOP AT rows_of( iv_table = `MVKE` iv_where = |MATNR = { q( lv_ref ) }| ) INTO DATA(lt_mv).
      DATA(lr_s) = new_line( lr_sal ).
      copy_by_roll( it_src = lt_mv iv_src_table = `MVKE` ir_line = lr_s it_skip = lt_skip ).
      set( ir_line = lr_s iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_s iv_field = `MATERIAL` iv_value = lv_new ).
      append( ir_table = lr_sal ir_line = lr_s ).
      append( ir_table = lr_salx ir_line = x_line( ir_line = lr_s ir_xtable = lr_salx ) ).
      lv_areas = |{ lv_areas } { value_of( it_fv = lt_mv iv_field = `VKORG` ) }/{ value_of( it_fv = lt_mv iv_field = `VTWEG` ) }|.
    ENDLOOP.
    IF lv_areas IS NOT INITIAL.
      set( ir_line = lr_head iv_field = `SALES_VIEW` iv_value = 'X' ).
      APPEND |Sales views:{ lv_areas }| TO lt_plan.
    ELSE.
      APPEND `No sales views: the reference has none, so the article cannot be listed until it gets one` TO lt_plan.
    ENDIF.

    " tax classification (MLAN): TAXM1..9 with the country's tax types (TSTL)
    DATA(lv_tax) = ``.
    LOOP AT rows_of( iv_table = `MLAN` iv_where = |MATNR = { q( lv_ref ) }| ) INTO DATA(lt_ml).
      DATA(lv_aland) = value_of( it_fv = lt_ml iv_field = `ALAND` ).
      DATA(lr_x) = new_line( lr_tax ).
      set( ir_line = lr_x iv_field = `FUNCTION` iv_value = `004` ).
      set( ir_line = lr_x iv_field = `MATERIAL` iv_value = lv_new ).
      set( ir_line = lr_x iv_field = `DEPCOUNTRY` iv_value = lv_aland ).
      DO 9 TIMES.
        DATA(lv_taxm) = value_of( it_fv = lt_ml iv_field = |TAXM{ sy-index }| ).
        CHECK lv_taxm IS NOT INITIAL.
        DATA(lv_tatyp) = value_of( it_fv = row_of( iv_table = `TSTL` iv_where = |TALND = { q( lv_aland ) } AND LFDNR = '{ sy-index }'| )
                                   iv_field = `TATYP` ).
        set( ir_line = lr_x iv_field = |TAX_TYPE_{ sy-index }| iv_value = lv_tatyp ).
        set( ir_line = lr_x iv_field = |TAXCLASS_{ sy-index }| iv_value = lv_taxm ).
        lv_tax = |{ lv_tax } { lv_aland } { lv_tatyp }={ lv_taxm }|.
      ENDDO.
      append( ir_table = lr_tax ir_line = lr_x ).
    ENDLOOP.
    IF lv_tax IS NOT INITIAL.
      APPEND |Tax classification:{ lv_tax }| TO lt_plan.
    ENDIF.

    DATA(lv_rc) = call_fm( EXPORTING iv_fm = lc_fm
                                     it_par = VALUE #( ( name = `HEADDATA`            kind = abap_func_exporting ref = lr_head )
                                                       ( name = `RETURN`              kind = abap_func_importing ref = lr_ret )
                                                       ( name = `CLIENTDATA`          kind = abap_func_tables    ref = lr_cli )
                                                       ( name = `CLIENTDATAX`         kind = abap_func_tables    ref = lr_clix )
                                                       ( name = `ADDNLCLIENTDATA`     kind = abap_func_tables    ref = lr_add )
                                                       ( name = `ADDNLCLIENTDATAX`    kind = abap_func_tables    ref = lr_addx )
                                                       ( name = `MATERIALDESCRIPTION` kind = abap_func_tables    ref = lr_desc )
                                                       ( name = `UNITSOFMEASURE`      kind = abap_func_tables    ref = lr_uom )
                                                       ( name = `UNITSOFMEASUREX`     kind = abap_func_tables    ref = lr_uomx )
                                                       ( name = `INTERNATIONALARTNOS` kind = abap_func_tables    ref = lr_ean )
                                                       ( name = `SALESDATA`           kind = abap_func_tables    ref = lr_sal )
                                                       ( name = `SALESDATAX`          kind = abap_func_tables    ref = lr_salx )
                                                       ( name = `TAXCLASSIFICATIONS`  kind = abap_func_tables    ref = lr_tax ) )
                           CHANGING ct_messages = rs_resp-messages ).
    DATA(lv_errors) = return_messages( EXPORTING ir_return = lr_ret CHANGING ct_messages = rs_resp-messages ).
    DATA(lv_ok) = xsdbool( lv_rc = 0 AND lv_errors = 0 ).
    bapi_end( xsdbool( lv_ok = abap_true AND is_req-commit = abap_true ) ).

    DATA(ls_w) = VALUE ty_written( object = matnr_out( lv_new ) planned = lt_plan ).
    IF lv_ok = abap_false.
      rs_resp-status = 'error'.
      ls_w-result = `rejected by SAP; nothing was written`.
    ELSEIF is_req-commit = abap_false.
      ls_w-result = `dry run: SAP accepts it; rolled back`.
    ELSEIF count_of( iv_table = `MARA` iv_where = |MATNR = { q( lv_new ) }| ) = 0.
      rs_resp-status = 'error'.
      ls_w-result = `SAP reported success but MARA has no row for it`.
    ELSE.
      ls_w-result = |created: MARA, MAW1 { count_of( iv_table = `MAW1` iv_where = |MATNR = { q( lv_new ) }| ) }, | &&
                    |MVKE { count_of( iv_table = `MVKE` iv_where = |MATNR = { q( lv_new ) }| ) }, | &&
                    |MARM { count_of( iv_table = `MARM` iv_where = |MATNR = { q( lv_new ) }| ) }, | &&
                    |MEAN { count_of( iv_table = `MEAN` iv_where = |MATNR = { q( lv_new ) }| ) }, | &&
                    |MLAN { count_of( iv_table = `MLAN` iv_where = |MATNR = { q( lv_new ) }| ) }|.
    ENDIF.
    rs_resp-data_json = to_json( ls_w ).
    IF rs_resp-status IS INITIAL.
      rs_resp-status = 'ok'.
    ENDIF.
  ENDMETHOD.



  METHOD has_plants.
    SELECT SINGLE @abap_true FROM dd02l WHERE tabname = 'T001W' AND as4local = 'A' INTO @rv_ok.
  ENDMETHOD.


  METHOD may_read.
    DATA lv_view TYPE c LENGTH 30.
    lv_view = iv_table.
    CALL FUNCTION 'VIEW_AUTHORITY_CHECK'
      EXPORTING view_action                    = 'S'
                view_name                      = lv_view
                no_warning_for_clientindep     = abap_true
      EXCEPTIONS no_authority                  = 1
                 no_clientindependent_authority = 2
                 no_linedependent_authority     = 3
                 OTHERS                         = 4.
    rv_ok = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.


  METHOD fm_exists.
    DATA lv_fm TYPE rs38l_fnam.
    lv_fm = iv_fm.
    CALL FUNCTION 'FUNCTION_EXISTS' EXPORTING funcname = lv_fm EXCEPTIONS function_not_exist = 1 OTHERS = 2.
    rv_ok = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.


  METHOD valid_key.
    rv_ok = xsdbool( iv_key IS NOT INITIAL AND strlen( iv_key ) <= iv_len
                     AND to_upper( iv_key ) CO 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_' ).
  ENDMETHOD.


  METHOD split_list.
    SPLIT iv_list AT ',' INTO TABLE DATA(lt_raw).
    LOOP AT lt_raw INTO DATA(lv_raw).
      DATA(lv) = to_upper( condense( lv_raw ) ).
      IF lv IS NOT INITIAL AND NOT line_exists( rt_list[ table_line = lv ] ).
        APPEND lv TO rt_list.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD q.
    rv_lit = |'{ replace( val = iv_value sub = `'` with = `''` occ = 0 ) }'|.
  ENDMETHOD.


  METHOD matnr_in.
    DATA lv_out TYPE c LENGTH 40.
    TRY.
        CALL FUNCTION 'CONVERSION_EXIT_MATN1_INPUT'
          EXPORTING  input  = iv_matnr
          IMPORTING  output = lv_out
          EXCEPTIONS OTHERS = 1.
        rv_matnr = COND #( WHEN sy-subrc = 0 THEN condense( lv_out ) ELSE iv_matnr ).
      CATCH cx_root.
        rv_matnr = iv_matnr.
    ENDTRY.
  ENDMETHOD.


  METHOD matnr_out.
    DATA lv_out TYPE c LENGTH 40.
    TRY.
        CALL FUNCTION 'CONVERSION_EXIT_MATN1_OUTPUT'
          EXPORTING  input  = iv_matnr
          IMPORTING  output = lv_out
          EXCEPTIONS OTHERS = 1.
        rv_matnr = COND #( WHEN sy-subrc = 0 THEN condense( lv_out ) ELSE iv_matnr ).
      CATCH cx_root.
        rv_matnr = iv_matnr.
    ENDTRY.
  ENDMETHOD.


  METHOD cust_of.
    DATA lv_kunnr TYPE c LENGTH 10.
    CALL FUNCTION 'CONVERSION_EXIT_ALPHA_INPUT' EXPORTING input = iv_site IMPORTING output = lv_kunnr.
    rv_cust = lv_kunnr.
  ENDMETHOD.


  METHOD fv_of.
    DATA(lo_struct) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_data( is_row ) ).
    " COMPONENTS is flattened: fields inside DDIC includes are listed too
    LOOP AT lo_struct->components INTO DATA(ls_comp).
      ASSIGN COMPONENT ls_comp-name OF STRUCTURE is_row TO FIELD-SYMBOL(<lv>).
      CHECK sy-subrc = 0.
      APPEND VALUE #( field = ls_comp-name value = condense( CONV string( <lv> ) ) ) TO rt_fv.
    ENDLOOP.
  ENDMETHOD.


  METHOD row_of.
    DATA lr_row TYPE REF TO data.
    FIELD-SYMBOLS <ls_row> TYPE any.
    TRY.
        CREATE DATA lr_row TYPE (iv_table).
        ASSIGN lr_row->* TO <ls_row>.
        SELECT SINGLE * FROM (iv_table) WHERE (iv_where) INTO @<ls_row>.
        IF sy-subrc = 0.
          rt_fv = fv_of( <ls_row> ).
        ENDIF.
      CATCH cx_root.
        CLEAR rt_fv.   " table missing on this release, or not readable
    ENDTRY.
  ENDMETHOD.


  METHOD rows_of.
    DATA lr_tab TYPE REF TO data.
    FIELD-SYMBOLS <lt> TYPE STANDARD TABLE.
    TRY.
        CREATE DATA lr_tab TYPE STANDARD TABLE OF (iv_table).
        ASSIGN lr_tab->* TO <lt>.
        SELECT * FROM (iv_table) WHERE (iv_where) INTO TABLE @<lt> UP TO @iv_max ROWS.
        LOOP AT <lt> ASSIGNING FIELD-SYMBOL(<ls>).
          APPEND fv_of( <ls> ) TO rt_rows.
        ENDLOOP.
      CATCH cx_root.
        CLEAR rt_rows.
    ENDTRY.
  ENDMETHOD.


  METHOD count_of.
    TRY.
        SELECT COUNT(*) FROM (iv_table) WHERE (iv_where) INTO @rv_n.
      CATCH cx_root.
        rv_n = 0.
    ENDTRY.
  ENDMETHOD.


  METHOD value_of.
    READ TABLE it_fv INTO DATA(ls_fv) WITH KEY field = iv_field.
    IF sy-subrc = 0.
      rv_value = condense( ls_fv-value ).
    ENDIF.
  ENDMETHOD.


  METHOD add.
    APPEND VALUE #( level = iv_level area = iv_area object = iv_object check = iv_check text = iv_text fix = iv_fix ) TO ct_find.
  ENDMETHOD.


  METHOD param_ref.
    DATA lv_fm TYPE c LENGTH 30.
    DATA lv_par TYPE c LENGTH 30.
    lv_fm  = iv_fm.
    lv_par = iv_param.
    SELECT SINGLE paramtype, structure FROM fupararef
      WHERE funcname = @lv_fm AND parameter = @lv_par AND r3state = 'A'
      INTO @DATA(ls_p).
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE cx_sy_dyn_call_param_missing.
    ENDIF.
    DATA(lv_type) = CONV string( ls_p-structure ).
    IF ls_p-paramtype = 'T'.
      CREATE DATA rr_ref TYPE STANDARD TABLE OF (lv_type) WITH DEFAULT KEY.
    ELSE.
      CREATE DATA rr_ref TYPE (lv_type).
    ENDIF.
  ENDMETHOD.


  METHOD new_line.
    FIELD-SYMBOLS <lt> TYPE STANDARD TABLE.
    ASSIGN ir_table->* TO <lt>.
    CREATE DATA rr_line LIKE LINE OF <lt>.
  ENDMETHOD.


  METHOD set.
    ASSIGN ir_line->* TO FIELD-SYMBOL(<ls>).
    ASSIGN COMPONENT iv_field OF STRUCTURE <ls> TO FIELD-SYMBOL(<lv>).
    IF sy-subrc = 0.
      <lv> = iv_value.
    ENDIF.
  ENDMETHOD.


  METHOD get.
    ASSIGN ir_line->* TO FIELD-SYMBOL(<ls>).
    ASSIGN COMPONENT iv_field OF STRUCTURE <ls> TO FIELD-SYMBOL(<lv>).
    IF sy-subrc = 0.
      rv_value = condense( CONV string( <lv> ) ).
    ENDIF.
  ENDMETHOD.


  METHOD append.
    FIELD-SYMBOLS <lt> TYPE STANDARD TABLE.
    ASSIGN ir_table->* TO <lt>.
    ASSIGN ir_line->* TO FIELD-SYMBOL(<ls>).
    APPEND <ls> TO <lt>.
  ENDMETHOD.


  METHOD copy_by_roll.
    DATA lt_roll TYPE STANDARD TABLE OF string WITH DEFAULT KEY.
    " source fields by data element; a data element used twice in the source is ambiguous and skipped
    DATA(lo_src) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_name( iv_src_table ) ).
    DATA(lt_src) = lo_src->get_ddic_field_list( ).
    ASSIGN ir_line->* TO FIELD-SYMBOL(<ls>).
    DATA(lo_dst) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_data( <ls> ) ).
    DATA(lt_dst) = lo_dst->get_ddic_field_list( ).
    LOOP AT lt_dst INTO DATA(ls_d) WHERE rollname IS NOT INITIAL.
      CHECK NOT line_exists( it_skip[ table_line = CONV string( ls_d-rollname ) ] ).
      DATA(lv_hits) = 0.
      DATA(lv_src_field) = ``.
      LOOP AT lt_src INTO DATA(ls_s) WHERE rollname = ls_d-rollname.
        lv_hits += 1.
        lv_src_field = ls_s-fieldname.
      ENDLOOP.
      CHECK lv_hits = 1.
      DATA(lv_value) = value_of( it_fv = it_src iv_field = lv_src_field ).
      CHECK lv_value IS NOT INITIAL.
      ASSIGN COMPONENT ls_d-fieldname OF STRUCTURE <ls> TO FIELD-SYMBOL(<lv>).
      CHECK sy-subrc = 0.
      TRY.
          <lv> = lv_value.
        CATCH cx_root.
          CLEAR <lv>.
      ENDTRY.
    ENDLOOP.
  ENDMETHOD.


  METHOD x_line.
    FIELD-SYMBOLS <lt> TYPE STANDARD TABLE.
    " ir_xtable is the X parameter: a table (a line of it is returned) or a structure
    ASSIGN ir_xtable->* TO FIELD-SYMBOL(<xany>).
    IF cl_abap_typedescr=>describe_by_data( <xany> )->kind = cl_abap_typedescr=>kind_table.
      ASSIGN ir_xtable->* TO <lt>.
      CREATE DATA rr_x LIKE LINE OF <lt>.
    ELSE.
      CREATE DATA rr_x LIKE <xany>.
    ENDIF.
    ASSIGN rr_x->* TO FIELD-SYMBOL(<x>).
    ASSIGN ir_line->* TO FIELD-SYMBOL(<d>).
    DATA(lo_x) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_data( <x> ) ).
    LOOP AT lo_x->get_ddic_field_list( ) INTO DATA(ls_f).
      ASSIGN COMPONENT ls_f-fieldname OF STRUCTURE <d> TO FIELD-SYMBOL(<dv>).
      CHECK sy-subrc = 0.
      ASSIGN COMPONENT ls_f-fieldname OF STRUCTURE <x> TO FIELD-SYMBOL(<xv>).
      CHECK sy-subrc = 0.
      IF ls_f-rollname = 'BAPIUPDATE'.
        IF <dv> IS NOT INITIAL.
          <xv> = 'X'.
        ENDIF.
      ELSE.
        <xv> = <dv>.   " key fields (function, material, unit, sales area, ...)
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD call_fm.
    DATA: lt_ptab TYPE abap_func_parmbind_tab,
          lt_etab TYPE abap_func_excpbind_tab,
          lv_text TYPE c LENGTH 255,
          lv_fm   TYPE c LENGTH 30.
    lv_fm = iv_fm.
    LOOP AT it_par INTO DATA(ls_p).
      INSERT VALUE #( name = to_upper( ls_p-name ) kind = ls_p-kind value = ls_p-ref ) INTO TABLE lt_ptab.
    ENDLOOP.
    " numbered exceptions of the function, then SAP messages and the rest
    SELECT parameter, pposition FROM fupararef
      WHERE funcname = @lv_fm AND paramtype = 'X' AND r3state = 'A'
      ORDER BY pposition INTO TABLE @DATA(lt_exc).
    LOOP AT lt_exc INTO DATA(ls_e).
      INSERT VALUE #( name = ls_e-parameter value = CONV i( ls_e-pposition ) ) INTO TABLE lt_etab.
    ENDLOOP.
    INSERT VALUE #( name = 'ERROR_MESSAGE' value = 98 ) INTO TABLE lt_etab.
    INSERT VALUE #( name = 'OTHERS' value = 99 ) INTO TABLE lt_etab.
    CALL FUNCTION lv_fm PARAMETER-TABLE lt_ptab EXCEPTION-TABLE lt_etab.
    rv_rc = sy-subrc.
    IF rv_rc = 98.
      MESSAGE ID sy-msgid TYPE 'S' NUMBER sy-msgno WITH sy-msgv1 sy-msgv2 sy-msgv3 sy-msgv4 INTO lv_text.
      APPEND |{ sy-msgty } { sy-msgid } { sy-msgno }: { lv_text }| TO ct_messages.
    ELSEIF rv_rc <> 0 AND sy-msgid IS NOT INITIAL.
      MESSAGE ID sy-msgid TYPE 'S' NUMBER sy-msgno WITH sy-msgv1 sy-msgv2 sy-msgv3 sy-msgv4 INTO lv_text.
      APPEND |{ iv_fm } exception { rv_rc }, last message { sy-msgid } { sy-msgno }: { lv_text }| TO ct_messages.
    ENDIF.
  ENDMETHOD.


  METHOD return_messages.
    FIELD-SYMBOLS: <lt> TYPE STANDARD TABLE,
                   <ls> TYPE any.
    DATA lt_lines TYPE STANDARD TABLE OF REF TO data WITH DEFAULT KEY.
    DATA lr TYPE REF TO data.
    ASSIGN ir_return->* TO FIELD-SYMBOL(<any>).
    DATA(lo) = cl_abap_typedescr=>describe_by_data( <any> ).
    IF lo->kind = cl_abap_typedescr=>kind_table.
      ASSIGN ir_return->* TO <lt>.
      LOOP AT <lt> REFERENCE INTO lr.
        APPEND lr TO lt_lines.
      ENDLOOP.
    ELSE.
      APPEND ir_return TO lt_lines.
    ENDIF.
    LOOP AT lt_lines INTO lr.
      ASSIGN lr->* TO <ls>.
      ASSIGN COMPONENT 'TYPE' OF STRUCTURE <ls> TO FIELD-SYMBOL(<type>).
      CHECK sy-subrc = 0 AND <type> IS NOT INITIAL.
      ASSIGN COMPONENT 'ID' OF STRUCTURE <ls> TO FIELD-SYMBOL(<id>).
      ASSIGN COMPONENT 'NUMBER' OF STRUCTURE <ls> TO FIELD-SYMBOL(<no>).
      ASSIGN COMPONENT 'MESSAGE' OF STRUCTURE <ls> TO FIELD-SYMBOL(<msg>).
      APPEND |{ <type> } { <id> } { <no> }: { <msg> }| TO ct_messages.
      IF <type> CA 'EAX'.
        rv_errors += 1.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.


  METHOD bapi_end.
    IF iv_commit = abap_true.
      CALL FUNCTION 'BAPI_TRANSACTION_COMMIT' EXPORTING wait = abap_true.
    ELSE.
      CALL FUNCTION 'BAPI_TRANSACTION_ROLLBACK'.
    ENDIF.
  ENDMETHOD.


  METHOD to_json.
    /ui2/cl_json=>serialize( EXPORTING data = ia_data pretty_name = /ui2/cl_json=>pretty_mode-none
                             RECEIVING r_json = rv_json ).
  ENDMETHOD.

ENDCLASS.
